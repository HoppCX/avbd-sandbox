// Cuts solids into convex pieces, as a crack would: every seed takes what is nearer to it than to any other. Runs while a scene is built.
//
// A solid that is not convex, such as the wall of a jar, is given as convex blocks that lie side by side. A piece then has one part from every block it
// reaches into. The hulls of two pieces never overlap, however the solid is curved: the plane halfway between their seeds keeps them apart.
import type { Rng } from './rng.ts';
import { convexHull, hullMass, MOST_VERTICES } from './hull.ts';
import * as v3 from './vec.ts';
import type { ReadonlyVec3, Vec3 } from './vec.ts';

/** A convex solid as its faces, each counterclockwise from outside. */
export interface Block {
  faces: Vec3[][];
  /** For each face the seed on its other side, or -1 where it belongs to the surface of the block. */
  beyond: number[];
}

export interface Part { block: Block; /** Index of the block it was cut from. */ of: number }

export interface Piece {
  parts: Part[];
  volume: number;
  centroid: Vec3;
}

/** The crack between two pieces: area, its centre, and how far it reaches from there (root mean square distance). */
export interface Bond { a: number; b: number; area: number; centre: Vec3; spread: number }

export interface Fracture { pieces: Piece[]; bonds: Bond[]; /** The seeds that got a piece, in the same order. */ seeds: Vec3[] }

export function blockOf(points: readonly ReadonlyVec3[]): Block {
  const { vertices, faces } = convexHull(points);
  return { faces: faces.map((f) => f.loop.map((i) => vertices[i]!)), beyond: faces.map(() => -1) };
}

/** The part of a block where normal . x <= offset; null if nothing is left. The normal has unit length. */
export function clip(block: Block, normal: ReadonlyVec3, offset: number, beyond = -1, eps = 1e-7): Block | null {
  const height = (p: ReadonlyVec3): number => v3.dot(normal, p) - offset;
  let above = false, below = false;
  for (const face of block.faces) for (const p of face) { const h = height(p); above ||= h > eps; below ||= h < -eps; }
  if (!above) return block;
  if (!below) return null;
  const out: Block = { faces: [], beyond: [] }, rim: Vec3[] = [];
  const onRim = (p: Vec3): void => { if (!rim.some((q) => v3.distance(p, q) <= 4 * eps)) rim.push(p); };
  block.faces.forEach((face, f) => {
    const kept: Vec3[] = [];
    face.forEach((p, i) => {
      const q = face[(i + 1) % face.length]!, hp = height(p), hq = height(q);
      if (hp <= eps) { kept.push(p); if (hp >= -eps) onRim(p); }
      if ((hp > eps && hq < -eps) || (hp < -eps && hq > eps)) { const cut = v3.addScaled(p, v3.sub(q, p), hp / (hp - hq)); kept.push(cut); onRim(cut); }
    });
    // A face that only touches the plane leaves an edge or a corner.
    if (kept.length >= 3 && kept.some((p) => height(p) < -eps)) { out.faces.push(kept); out.beyond.push(block.beyond[f]!); }
  });
  if (rim.length < 3) return out.faces.length >= 4 ? out : null;
  const middle = v3.scale(rim.reduce<Vec3>((sum, p) => v3.add(sum, p), [0, 0, 0]), 1 / rim.length), u = v3.anyPerpendicular(normal), w = v3.cross(normal, u);
  const angle = (p: Vec3): number => { const d = v3.sub(p, middle); return Math.atan2(v3.dot(d, w), v3.dot(d, u)); };
  out.faces.push(rim.sort((p, q) => angle(p) - angle(q)));
  out.beyond.push(beyond);
  return out;
}

function faceArea(face: readonly Vec3[]): { area: number; centre: Vec3 } {
  let area = 0;
  let centre: Vec3 = [0, 0, 0];
  for (let k = 1; k + 1 < face.length; k++) {
    const [a, b, c] = [face[0]!, face[k]!, face[k + 1]!], own = v3.length(v3.cross(v3.sub(b, a), v3.sub(c, a))) / 2;
    area += own;
    centre = v3.addScaled(centre, v3.add(a, v3.add(b, c)), own / 3);
  }
  return { area, centre: area > 0 ? v3.scale(centre, 1 / area) : v3.clone(face[0]!) };
}

export function blockMass({ faces }: Block): { volume: number; centroid: Vec3 } {
  const inside = faces[0]![0]!;
  let volume = 0;
  let first: Vec3 = [0, 0, 0];
  for (const face of faces) {
    for (let k = 1; k + 1 < face.length; k++) {
      const [a, b, c] = [face[0]!, face[k]!, face[k + 1]!].map((p) => v3.sub(p, inside)) as [Vec3, Vec3, Vec3], sixth = v3.dot(a, v3.cross(b, c)) / 6;
      volume += sixth;
      first = v3.addScaled(first, v3.add(a, v3.add(b, c)), sixth / 4);
    }
  }
  return { volume, centroid: volume > 0 ? v3.add(inside, v3.scale(first, 1 / volume)) : v3.clone(inside) };
}

/** Pieces smaller than `least` (m^3) are not made: their seeds are left out, and the neighbours grow into the gap. */
export function shatter(blocks: readonly Block[], seeds: readonly ReadonlyVec3[], least = 0): Fracture {
  let left = seeds.map((s) => v3.clone(s));
  for (;;) {
    const cut = cells(blocks, left), small = new Set(cut.pieces.flatMap((p, i) => (p.volume <= least ? [i] : [])));
    if (small.size === 0) return { ...cut, seeds: left };
    if (small.size === left.length) throw new Error('shatter: every piece is too small');
    left = left.filter((_, i) => !small.has(i));
  }
}

function cells(blocks: readonly Block[], seeds: readonly Vec3[]): Omit<Fracture, 'seeds'> {
  const pieces = seeds.map((): Piece => ({ parts: [], volume: 0, centroid: [0, 0, 0] }));
  const cracks = new Map<string, { a: number; b: number; area: number; first: Vec3; second: number }>();
  blocks.forEach((whole, of) => {
    const { centroid } = blockMass(whole), reach = Math.max(...whole.faces.flat().map((p) => v3.distance(p, centroid)));
    const away = seeds.map((s) => v3.distance(s, centroid)), nearest = Math.min(...away);
    // No point of the block is nearer to any other seed than to the one nearest to its middle.
    const near = seeds.map((_, i) => i).filter((i) => away[i]! <= nearest + 2 * reach).sort((i, j) => away[i]! - away[j]!);
    for (const i of near) {
      let block: Block | null = whole;
      for (const j of near) {
        if (i === j || !block) continue;
        const d = v3.sub(seeds[j]!, seeds[i]!), length = v3.length(d);
        if (length < 1e-9) throw new Error('shatter: two seeds in one place');
        const normal = v3.scale(d, 1 / length);
        block = clip(block, normal, v3.dot(normal, v3.lerp(seeds[i]!, seeds[j]!, 0.5)), j);
      }
      if (!block) continue;
      const { volume, centroid: own } = blockMass(block), piece = pieces[i]!;
      if (!(volume > 1e-12)) continue;
      piece.parts.push({ block, of });
      piece.volume += volume;
      piece.centroid = v3.addScaled(piece.centroid, own, volume);
      block.faces.forEach((face, f) => {
        const j = block.beyond[f]!;
        if (j <= i) return; // the other side of this crack has the same area
        const key = `${i},${j}`, from = seeds[i]!, { area, centre } = faceArea(face);
        let crack = cracks.get(key);
        if (!crack) cracks.set(key, (crack = { a: i, b: j, area: 0, first: [0, 0, 0], second: 0 }));
        crack.area += area;
        crack.first = v3.addScaled(crack.first, v3.sub(centre, from), area);
        for (const p of face) crack.second += (area * v3.distance(p, from) ** 2) / face.length;
      });
    }
  });
  for (const p of pieces) if (p.volume > 0) p.centroid = v3.scale(p.centroid, 1 / p.volume);
  const bonds = [...cracks.values()].filter((c) => c.area > 1e-9).map(({ a, b, area, first, second }): Bond => {
    const centre = v3.scale(first, 1 / area);
    return { a, b, area, centre: v3.add(centre, seeds[a]!), spread: Math.sqrt(Math.max(0, second / area - v3.dot(centre, centre))) };
  });
  return { pieces, bonds };
}

/** Directions spread evenly over the sphere, along a spiral. */
const VIEWS = Array.from({ length: 1000 }, (_, i): Vec3 => {
  const y = 1 - (2 * i + 1) / 1000, r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5));
  return [r * Math.cos(a), y, r * Math.sin(a)];
});

/** At most `most` of the points, which span nearly the same hull: the corners that stick out in most directions, so the sharpest ones. */
export function fewCorners(points: readonly ReadonlyVec3[], most = MOST_VERTICES): Vec3[] {
  const all: Vec3[] = [];
  for (const p of points) if (!all.some((q) => v3.distance(p, q) < 1e-6)) all.push(v3.clone(p));
  if (all.length <= most) return all;
  const views = all.map(() => 0);
  for (const d of VIEWS) {
    let first = 0, farthest = -Infinity;
    for (let i = 0; i < all.length; i++) { const h = v3.dot(all[i]!, d); if (h > farthest) { farthest = h; first = i; } }
    views[first]!++;
  }
  return all.map((_, i) => i).filter((i) => views[i]! > 0).sort((i, j) => views[j]! - views[i]!).slice(0, most).map((i) => all[i]!);
}

/** Points that span the hull a piece collides with. */
export const pieceHull = ({ parts }: Pick<Piece, 'parts'>): Vec3[] => fewCorners(parts.flatMap((p) => p.block.faces.flat()));

/** Points spread evenly with respect to `spacing`: each is the best of several tries, the one that keeps farthest from the others. */
export function scatter(rng: Rng, count: number, sample: (rng: Rng) => Vec3, spacing: (p: ReadonlyVec3) => number = () => 1): Vec3[] {
  const found: Vec3[] = [];
  while (found.length < count) {
    let best = sample(rng), farthest = -1;
    for (let k = 0; k < 24 + found.length / 2; k++) {
      const p = sample(rng), free = found.reduce((least, q) => Math.min(least, v3.distance(p, q)), Infinity) / spacing(p);
      if (free > farthest) { farthest = free; best = p; }
      if (found.length === 0) break;
    }
    found.push(best);
  }
  return found;
}

/** One circle of the wall of a vessel: radius and height on the outside and on the inside. */
export interface Ring { outer: [number, number]; inner: [number, number] }

/**
 * The wall of a vessel with a round plan, between each two rings one block for each of `sides`. Seen from the axis Y, side k reaches from corner k to k + 1,
 * and corner 0 lies on +Z. Blocks go round first and then up.
 */
export function shell(rings: readonly Ring[], sides: number): Block[] {
  const at = ([r, y]: readonly [number, number], k: number): Vec3 => { const a = (2 * Math.PI * k) / sides; return [r * Math.sin(a), y, r * Math.cos(a)]; };
  return rings.slice(1).flatMap((up, n) => Array.from({ length: sides }, (_, k): Block => {
    const low = rings[n]!, [a, b, c, d] = [at(low.outer, k), at(low.outer, k + 1), at(up.outer, k + 1), at(up.outer, k)];
    const [p, q, r, s] = [at(low.inner, k), at(low.inner, k + 1), at(up.inner, k + 1), at(up.inner, k)];
    return { faces: [[a, b, c, d], [q, p, s, r], [a, p, q, b], [d, c, r, s], [b, q, r, c], [p, a, d, s]], beyond: [-1, -1, -1, -1, -1, -1] };
  }));
}

/** Volume of the convex hull of a piece over that of the piece: 1 for a convex one, more for a sherd that is curved. */
export const fullness = (piece: Piece): number => hullMass(convexHull(piece.parts.flatMap((p) => p.block.faces.flat()), Infinity)).volume / piece.volume;
