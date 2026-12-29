// Where a new piece comes to lie. Pieces align with what is under the pointer and move in steps of half their own size, so walls and towers come out
// straight without anybody aiming.
import { hullOf, placedHull, type PlacedHull } from '../math/hull.ts';
import * as quat from '../math/quat.ts';
import { createRng } from '../math/rng.ts';
import * as v3 from '../math/vec.ts';
import type { ColliderDesc, Quat, SpawnSpec, Vec3 } from '../scene/types.ts';
import type { PickHit } from '../sim/types.ts';
import type { Ray } from './camera.ts';
import type { ToolOptions } from './state.ts';

export type Solid = SpawnSpec['shape'];
export interface Place { pos: Vec3; rot: Quat }

/** The most pieces in one row. */
export const LONGEST_ROW = 40;

/** Proportions of the ready-made pieces, the largest being 1. */
const HALF: Readonly<Record<'box' | 'brick' | 'plank' | 'plate', Vec3>> = {
  box: [0.5, 0.5, 0.5], brick: [0.5, 0.17, 0.25], plank: [0.5, 0.04, 0.1], plate: [0.5, 0.04, 0.5],
};

const ring = (corners: number, radius: number, y: number, turn = 0): Vec3[] =>
  Array.from({ length: corners }, (_, i): Vec3 => { const a = (2 * Math.PI * (i + turn)) / corners; return [radius * Math.cos(a), y, radius * Math.sin(a)]; });

/** A cut stone of eight sides, with the angles of a brilliant (crown 34 degrees, pavilion 41). It lies on one side of its point, as one put down does. */
function gem(): Vec3[] {
  const steep = Math.tan((40.75 * Math.PI) / 180), points = [...ring(8, 0.5, 0, 0.5), ...ring(8, 0.29, 0.14), [0, -0.5 * Math.cos(Math.PI / 8) * steep, 0] as Vec3];
  const over = quat.fromAxisAngle([0, 0, 1], (40.75 * Math.PI) / 180);
  return points.map((p) => quat.rotate(over, p));
}

/** Always the same one, split off flat where it lies. */
function rock(): Vec3[] {
  const rng = createRng(11), n = 22;
  return Array.from({ length: n }, (_, i): Vec3 => {
    const y = 1 - (2 * i + 1) / n, a = i * 2.4 + rng.range(-0.35, 0.35), r = Math.sqrt(1 - y * y) * rng.range(0.82, 1);
    return [0.5 * r * Math.cos(a), Math.max(-0.2, 0.36 * y * rng.range(0.85, 1.1)), 0.4 * r * Math.sin(a)];
  });
}

/** Hulls in the position in which they are put down. */
const CORNERS: Readonly<Record<'wedge' | 'pyramid' | 'gem' | 'rock', () => Vec3[]>> = {
  wedge: () => [-0.25, 0.25].flatMap((z): Vec3[] => [[-0.5, 0, z], [0.5, 0, z], [-0.5, 0.5, z]]),
  pyramid: () => [...ring(4, Math.SQRT1_2, 0, 0.5), [0, Math.SQRT1_2, 0]],
  gem, rock,
};
const made = new Map<string, PlacedHull>();
function hullPiece(shape: keyof typeof CORNERS): PlacedHull {
  let piece = made.get(shape);
  if (!piece) made.set(shape, (piece = placedHull(CORNERS[shape]())));
  return piece;
}

export function solidOf({ shape, size, copy }: ToolOptions['spawn']): Solid {
  if (copy) return scaled(copy.shape, size / copy.size);
  switch (shape) {
    case 'sphere': return { type: 'sphere', radius: size / 2 };
    case 'capsule': return { type: 'capsule', radius: size * 0.225, halfLength: size * 0.275 };
    case 'drum': return { type: 'cylinder', radius: size * 0.34, halfLength: size / 2 };
    case 'coin': return { type: 'cylinder', radius: size / 2, halfLength: size * 0.06 };
    case 'wedge': case 'pyramid': case 'gem': case 'rock': return scaled(hullPiece(shape).shape, size);
    default: return { type: 'box', half: v3.scale(HALF[shape], size) };
  }
}

/** How the frame of a piece lies when the piece is in its usual position: that of a hull follows its principal axes. A copy is turned like its original. */
export function restOf({ shape, copy }: ToolOptions['spawn']): Quat {
  return !copy && shape in CORNERS ? hullPiece(shape as keyof typeof CORNERS).rot : quat.identity();
}

/** The latest size of every hull. The outline asks for the same one in every frame, and its faces are kept with the list of its points. */
const latest = new WeakMap<readonly Vec3[], { by: number; solid: Solid }>();
function scaledHull(points: readonly Vec3[], by: number): Solid {
  const kept = latest.get(points);
  if (kept?.by === by) return kept.solid;
  const solid: Solid = { type: 'hull', points: points.map((p) => v3.scale(p, by)) };
  latest.set(points, { by, solid });
  return solid;
}

function scaled(s: Solid, by: number): Solid {
  switch (s.type) {
    case 'box': return { type: 'box', half: v3.scale(s.half, by) };
    case 'sphere': return { type: 'sphere', radius: s.radius * by };
    case 'capsule': case 'cylinder': return { type: s.type, radius: s.radius * by, halfLength: s.halfLength * by };
    case 'hull': return by === 1 ? s : scaledHull(s.points, by);
  }
}

/** Where a body has to be for one of its colliders to be at `place`. */
export function bodyAt(place: Place, collider: ColliderDesc): Place {
  const rot = quat.normalize(quat.mul(place.rot, quat.conj(collider.rot)));
  return { rot, pos: v3.sub(place.pos, quat.rotate(rot, collider.pos)) };
}

export function extentOfSolid(s: Solid): number {
  switch (s.type) {
    case 'box': return 2 * Math.max(...s.half);
    case 'sphere': return 2 * s.radius;
    case 'capsule': return 2 * (s.radius + s.halfLength);
    case 'cylinder': return 2 * Math.max(s.radius, s.halfLength);
    case 'hull': return Math.max(...[0, 1, 2].map((k) => Math.max(...s.points.map((p) => p[k]!)) - Math.min(...s.points.map((p) => p[k]!))));
  }
}

/** How far a solid reaches from its centre in the direction of a unit vector. */
export function reach(s: Solid, rot: Quat, direction: Vec3): number {
  const d = quat.rotateInv(rot, direction);
  switch (s.type) {
    case 'sphere': return s.radius;
    case 'capsule': return s.radius + Math.abs(d[1]) * s.halfLength;
    case 'cylinder': return s.radius * Math.hypot(d[0], d[2]) + Math.abs(d[1]) * s.halfLength;
    case 'box': return Math.abs(d[0]) * s.half[0] + Math.abs(d[1]) * s.half[1] + Math.abs(d[2]) * s.half[2];
    case 'hull': return s.points.reduce((most, p) => Math.max(most, v3.dot(p, d)), 0);
  }
}

/** From end to end along a direction, and where the middle of that is, counted from the centre of mass. */
function span(s: Solid, rot: Quat, axis: Vec3): { half: number; middle: number } {
  const ahead = reach(s, rot, axis), behind = s.type === 'hull' ? reach(s, rot, v3.neg(axis)) : ahead;
  return { half: (ahead + behind) / 2, middle: (ahead - behind) / 2 };
}

/** A flat surface with directions of its own. */
interface Ground {
  /** Upright, and along its edges. */
  align: Quat;
  /** Two directions in the surface, and how far it reaches from `centre` along each. */
  axes: readonly [Vec3, Vec3];
  half: readonly [number, number];
  centre: Vec3;
}

const UP: Vec3 = [0, 1, 0];
const largest = (axes: readonly Vec3[], along: Vec3): number => axes.reduce((best, a, i) => (Math.abs(v3.dot(a, along)) > Math.abs(v3.dot(axes[best]!, along)) + 1e-6 ? i : best), 0);
const facing = (a: Vec3, along: Vec3): Vec3 => (v3.dot(a, along) < 0 ? v3.neg(a) : a);

/** Null for what is round, where there is nothing to align with. */
function groundOf(hit: PickHit, collider: ColliderDesc | null): Ground | null {
  if (!collider) {
    if (hit.collider < 0) return null;
    // A plane has no edges. Its steps count from the middle of the world.
    const n = hit.normal, x = v3.normalize(v3.sub([1, 0, 0], v3.scale(n, n[0])), [0, 0, 1]), z = v3.cross(x, n);
    return { align: quat.fromBasis(x, n, z), axes: [x, z], half: [Infinity, Infinity], centre: [0, 0, 0] };
  }
  const block = hit.rotation && blockOf(collider.shape, quat.rotateInv(quat.mul(hit.rotation, collider.rot), hit.normal));
  if (!block || !hit.rotation) return null;
  const turn = quat.mul(hit.rotation, collider.rot), axes = block.axes.map((e) => quat.rotate(turn, e));
  // Of all the ways in which a box lies along another one, the one closest to upright.
  const y = largest(axes, UP), others = [0, 1, 2].filter((i) => i !== y), x = others[largest(others.map((i) => axes[i]!), [1, 0, 0])]!;
  const up = facing(axes[y]!, UP), side = facing(axes[x]!, [1, 0, 0]);
  const face = largest(axes, hit.normal), [i, j] = [0, 1, 2].filter((k) => k !== face) as [number, number];
  const body = v3.sub(hit.point, quat.rotate(hit.rotation, hit.local));
  return {
    align: quat.fromBasis(side, up, v3.cross(side, up)), axes: [axes[i]!, axes[j]!], half: [block.half[i]!, block.half[j]!],
    centre: v3.add(v3.add(body, quat.rotate(hit.rotation, collider.pos)), quat.rotate(turn, block.centre)),
  };
}

const AXES: readonly Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/**
 * The box whose face stands for the one that was hit, in the frame of the collider: the box itself, the one around a drum for its two ends, or for a
 * face of a hull the rectangle along its longest edge.
 */
function blockOf(shape: ColliderDesc['shape'], normal: Vec3): { axes: readonly Vec3[]; half: Vec3; centre: Vec3 } | null {
  if (shape.type === 'box') return { axes: AXES, half: shape.half, centre: [0, 0, 0] };
  if (shape.type === 'cylinder') return Math.abs(normal[1]) > 0.999 ? { axes: AXES, half: [shape.radius, shape.halfLength, shape.radius], centre: [0, 0, 0] } : null;
  if (shape.type !== 'hull') return null;
  const { vertices, faces } = hullOf(shape.points), face = faces.reduce((best, f) => (v3.dot(f.normal, normal) > v3.dot(best.normal, normal) ? f : best));
  const corners = face.loop.map((i) => vertices[i]!), edges = corners.map((p, i) => v3.sub(corners[(i + 1) % corners.length]!, p));
  const along = v3.normalize(edges.reduce((best, e) => (v3.length(e) > v3.length(best) + 1e-6 ? e : best))), axes = [along, face.normal, v3.cross(along, face.normal)];
  const ends = axes.map((a) => { const at = corners.map((p) => v3.dot(p, a)); return [Math.min(...at), Math.max(...at)] as const; });
  return {
    axes, half: ends.map(([lo, hi]) => (hi - lo) / 2) as Vec3,
    centre: ends.reduce<Vec3>((sum, [lo, hi], i) => v3.addScaled(sum, axes[i]!, (lo + hi) / 2), [0, 0, 0]),
  };
}

/** The nearest of: the middle, steps of half the piece from there, flush with an edge, centred on an edge. */
function step(at: number, piece: number, half: number): number {
  const marks = [Math.round(at / piece) * piece];
  if (Number.isFinite(half)) marks.push(half - piece, piece - half, half, -half);
  return marks.reduce((best, m) => (Math.abs(m - at) < Math.abs(best - at) ? m : best));
}

/**
 * On top of what was hit, or against its side. `turn` is how the piece has been turned from its usual position. `free` leaves it exactly where the
 * pointer is.
 */
export function placeOn(hit: PickHit, collider: ColliderDesc | null, solid: Solid, turn: Quat, free = false): Place {
  const ground = groundOf(hit, collider), rot = quat.normalize(quat.mul(ground?.align ?? quat.identity(), turn));
  let { point } = hit;
  if (ground && !free) {
    ground.axes.forEach((axis, i) => {
      const at = v3.dot(v3.sub(point, ground.centre), axis), { half, middle } = span(solid, rot, axis);
      point = v3.addScaled(point, axis, step(at, half, ground.half[i]!) - at - middle);
    });
  }
  return { pos: v3.addScaled(point, hit.normal, reach(solid, rot, v3.neg(hit.normal))), rot };
}

/**
 * A row of touching pieces from the first one towards the pointer: along the surface, or upwards from it, whichever is closest to where the pointer
 * is on the screen.
 */
export function rowTowards(first: Place, solid: Solid, hit: PickHit, collider: ColliderDesc | null, ray: Ray): Place[] {
  const axes = groundOf(hit, collider)?.axes ?? [];
  let row = { away: Infinity, axis: UP, along: 0 };
  for (const axis of [...axes, hit.normal]) {
    // The point of the line through the first piece that the pointer passes most closely.
    const across = v3.dot(axis, ray.direction), from = v3.sub(ray.origin, first.pos), slant = 1 - across * across;
    if (slant < 1e-6) continue;
    const along = (v3.dot(from, axis) - across * v3.dot(from, ray.direction)) / slant, seen = along * across - v3.dot(from, ray.direction);
    if (seen <= 0) continue;
    const away = v3.distance(v3.addScaled(first.pos, axis, along), v3.addScaled(ray.origin, ray.direction, seen)) / seen;
    if (away < row.away) row = { away, axis, along };
  }
  const length = 2 * span(solid, first.rot, row.axis).half, downwards = row.axis === hit.normal && row.along < 0;
  const more = downwards ? 0 : Math.min(LONGEST_ROW - 1, Math.floor(Math.abs(row.along) / length + 0.5));
  return Array.from({ length: more + 1 }, (_, i) => ({ pos: v3.addScaled(first.pos, row.axis, Math.sign(row.along) * i * length), rot: first.rot }));
}
