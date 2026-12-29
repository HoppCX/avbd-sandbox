// Convex polyhedra: from a handful of points to faces, edges, volume and inertia. Runs while a scene is built, never in a tick.
//
// Every plane through three points that has all others behind it is a face. That is slower than the usual incremental algorithms and has
// none of their trouble with four points in one plane: a face simply consists of all the points that lie in it.
import type { Quat } from '../scene/types.ts';
import * as mat3 from './mat3.ts';
import * as v3 from './vec.ts';
import type { ReadonlyVec3, Vec3 } from './vec.ts';

/** What the shaders have room for (src/gpu/wgsl/late/hull.wgsl). */
export const MOST_VERTICES = 32;

export interface HullFace {
  /** Outward, unit length; the face is where normal . x = offset. */
  normal: Vec3;
  offset: number;
  /** Vertex indices, counterclockwise from outside. */
  loop: number[];
}

/** From vertex a to b, with face `left` on the left seen from outside and `right` on the other side. */
export interface HullEdge { a: number; b: number; left: number; right: number }

export interface Hull {
  vertices: Vec3[];
  faces: HullFace[];
  edges: HullEdge[];
}

export interface HullMass {
  volume: number;
  centroid: Vec3;
  /** Per unit density, about the centroid. */
  tensor: mat3.Mat3;
}

/** The vertices that span the hull; throws if they span no volume or are more than `most`. Vertices keep the order of `points`. */
export function convexHull(points: readonly ReadonlyVec3[], most = MOST_VERTICES): Hull {
  let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])];
    hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])];
  }
  const size = Math.hypot(...v3.sub(hi, lo));
  if (!(size > 0 && Number.isFinite(size))) throw new Error('convexHull: the points span no volume');
  // Points that are almost in one plane can be sorted into faces that do not fit together. A coarser look settles it.
  for (let share = 1e-5; share < 0.02; share *= 4) {
    const hull = attempt(points, share * size);
    if (!hull) continue;
    if (hull.vertices.length > most) throw new Error(`convexHull: ${hull.vertices.length} vertices, ${most} are possible`);
    return hull;
  }
  throw new Error('convexHull: the points span no volume');
}

function attempt(input: readonly ReadonlyVec3[], eps: number): Hull | null {
  let vertices: Vec3[] = [];
  for (const p of input) if (!vertices.some((q) => v3.distance(p, q) <= 2 * eps)) vertices.push(v3.clone(p));
  // What lies within a face or an edge is no corner. Leaving it out can only make faces simpler, so this ends.
  for (;;) {
    if (vertices.length < 4) return null;
    const faces = facesOf(vertices, eps);
    const uses = vertices.map(() => 0);
    for (const f of faces) for (const i of f.loop) uses[i]!++;
    const kept = vertices.filter((_, i) => uses[i]! >= 3);
    if (kept.length === vertices.length) {
      const edges = edgesOf(faces);
      return edges && vertices.length - edges.length + faces.length === 2 ? { vertices, faces, edges } : null;
    }
    vertices = kept;
  }
}

/** Written out in plain numbers: 32 points have 4960 planes through three of them, and a file from a stranger may hold thousands of hulls. */
function facesOf(vertices: readonly Vec3[], eps: number): HullFace[] {
  const n = vertices.length, found = new Map<string, { members: number[]; normal: Vec3 }>();
  const at = Float64Array.from(vertices.flat());
  for (let i = 0; i < n; i++) {
    const x = at[3 * i]!, y = at[3 * i + 1]!, z = at[3 * i + 2]!;
    for (let j = i + 1; j < n; j++) {
      const ax = at[3 * j]! - x, ay = at[3 * j + 1]! - y, az = at[3 * j + 2]! - z, least = 4 * eps * Math.sqrt(ax * ax + ay * ay + az * az);
      for (let k = j + 1; k < n; k++) {
        const bx = at[3 * k]! - x, by = at[3 * k + 1]! - y, bz = at[3 * k + 2]! - z;
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        const area = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (area <= least) continue; // on one line
        nx /= area; ny /= area; nz /= area;
        const offset = nx * x + ny * y + nz * z;
        let above = false, below = false;
        for (let p = 0; p < 3 * n && !(above && below); p += 3) {
          const height = nx * at[p]! + ny * at[p + 1]! + nz * at[p + 2]! - offset;
          if (height > eps) above = true;
          else if (height < -eps) below = true;
        }
        if (above && below) continue;
        const members: number[] = [];
        for (let p = 0; p < n; p++) if (Math.abs(nx * at[3 * p]! + ny * at[3 * p + 1]! + nz * at[3 * p + 2]! - offset) <= eps) members.push(p);
        const key = members.join();
        if (!found.has(key)) found.set(key, { members, normal: above ? [-nx, -ny, -nz] : [nx, ny, nz] });
      }
    }
  }
  const all = [...found.values()].sort((a, b) => b.members.length - a.members.length), faces: HullFace[] = [], taken: Set<number>[] = [];
  for (const { members, normal } of all) {
    if (taken.some((t) => members.every((i) => t.has(i)))) continue;
    taken.push(new Set(members));
    const loop = around(vertices, members, normal, eps);
    if (loop.length >= 3) faces.push(planeOf(vertices, loop));
  }
  return faces;
}

/** The corners of a face in turn, without those that lie on the line between their neighbours. */
function around(vertices: readonly Vec3[], members: readonly number[], normal: Vec3, eps: number): number[] {
  const middle = v3.scale(members.reduce<Vec3>((sum, i) => v3.add(sum, vertices[i]!), [0, 0, 0]), 1 / members.length);
  const u = v3.anyPerpendicular(normal), w = v3.cross(normal, u);
  const angle = (i: number): number => { const d = v3.sub(vertices[i]!, middle); return Math.atan2(v3.dot(d, w), v3.dot(d, u)); };
  const loop = members.map((i) => ({ i, at: angle(i) })).sort((a, b) => a.at - b.at).map(({ i }) => i);
  for (let k = 0; k < loop.length && loop.length > 3; ) {
    const p = vertices[loop[(k + loop.length - 1) % loop.length]!]!, q = vertices[loop[(k + 1) % loop.length]!]!, d = v3.sub(q, p);
    if (v3.dot(v3.cross(v3.sub(vertices[loop[k]!]!, p), d), normal) <= eps * v3.length(d)) { loop.splice(k, 1); k = Math.max(0, k - 1); } else k++;
  }
  return loop;
}

/** Newell's normal: the best plane through a loop that is not quite flat. The offset is that of the outermost corner. */
function planeOf(vertices: readonly Vec3[], loop: number[]): HullFace {
  let m: Vec3 = [0, 0, 0];
  const origin = vertices[loop[0]!]!;
  loop.forEach((i, k) => { m = v3.add(m, v3.cross(v3.sub(vertices[i]!, origin), v3.sub(vertices[loop[(k + 1) % loop.length]!]!, origin))); });
  const normal = v3.normalize(m);
  return { normal, offset: Math.max(...loop.map((i) => v3.dot(normal, vertices[i]!))), loop };
}

/** Null unless every edge belongs to exactly two faces that run along it in opposite directions. */
function edgesOf(faces: readonly HullFace[]): HullEdge[] | null {
  const open = new Map<string, HullEdge>(), edges: HullEdge[] = [];
  for (const [f, { loop }] of faces.entries()) {
    for (const [k, a] of loop.entries()) {
      const b = loop[(k + 1) % loop.length]!, other = open.get(`${b},${a}`);
      if (open.has(`${a},${b}`)) return null;
      if (other) other.right = f;
      const edge = other ?? { a, b, left: f, right: -1 };
      open.set(`${a},${b}`, edge);
      if (!other) edges.push(edge);
    }
  }
  return edges.every((e) => e.right >= 0) ? edges : null;
}

/** Sums over the tetrahedra between a point inside and the triangles of the faces. */
export function hullMass(hull: Hull): HullMass {
  const inside = v3.scale(hull.vertices.reduce<Vec3>((sum, p) => v3.add(sum, p), [0, 0, 0]), 1 / hull.vertices.length);
  let volume = 0;
  let first: Vec3 = [0, 0, 0];
  const second = [0, 0, 0, 0, 0, 0]; // xx, yy, zz, xy, xz, yz
  for (const { loop } of hull.faces) {
    for (let k = 1; k + 1 < loop.length; k++) {
      const [a, b, c] = [loop[0]!, loop[k]!, loop[k + 1]!].map((i) => v3.sub(hull.vertices[i]!, inside)) as [Vec3, Vec3, Vec3];
      const six = v3.dot(a, v3.cross(b, c)), sum = v3.add(a, v3.add(b, c));
      volume += six / 6;
      first = v3.addScaled(first, sum, six / 24);
      const product = (i: number, j: number): number => (six / 120) * (a[i]! * a[j]! + b[i]! * b[j]! + c[i]! * c[j]! + sum[i]! * sum[j]!);
      second[0]! += product(0, 0); second[1]! += product(1, 1); second[2]! += product(2, 2);
      second[3]! += product(0, 1); second[4]! += product(0, 2); second[5]! += product(1, 2);
    }
  }
  const c = v3.scale(first, 1 / volume);
  const xx = second[0]! - volume * c[0] * c[0], yy = second[1]! - volume * c[1] * c[1], zz = second[2]! - volume * c[2] * c[2];
  const xy = second[3]! - volume * c[0] * c[1], xz = second[4]! - volume * c[0] * c[2], yz = second[5]! - volume * c[1] * c[2];
  return { volume, centroid: v3.add(inside, c), tensor: [yy + zz, -xy, -xz, -xy, xx + zz, -yz, -xz, -yz, xx + yy] };
}

const known = new WeakMap<readonly ReadonlyVec3[], Hull>();
/** The faces and edges of a hull shape. Its points are never changed, so they are found once. */
export function hullOf(points: readonly ReadonlyVec3[]): Hull {
  let hull = known.get(points);
  if (!hull) known.set(points, (hull = convexHull(points)));
  return hull;
}

/** A hull shape as colliders and visuals have it, and where its frame lies in that of the points it was made from. */
export interface PlacedHull { shape: { type: 'hull'; points: Vec3[] }; pos: Vec3; rot: Quat }

/** The convex hull of any points, moved to its centre of mass and turned to its principal axes, as the shape 'hull' wants it. */
export function placedHull(points: readonly ReadonlyVec3[]): PlacedHull {
  const { vertices, faces, edges } = convexHull(points), { centroid, tensor } = hullMass({ vertices, faces, edges });
  const off = Math.abs(tensor[1]) + Math.abs(tensor[2]) + Math.abs(tensor[5]), trace = tensor[0] + tensor[4] + tensor[8];
  const axes = off <= 1e-7 * trace ? null : mat3.eigenSymmetric(tensor);
  const back = axes && mat3.transpose(axes.vectors);
  const own = vertices.map((p) => { const d = v3.sub(p, centroid); return back ? mat3.mulVec(back, d) : d; });
  // Its faces and edges are those just found.
  known.set(own, { vertices: own, faces: faces.map(({ loop }) => planeOf(own, loop)), edges });
  return { shape: { type: 'hull', points: own }, pos: centroid, rot: axes?.rotation ?? [0, 0, 0, 1] };
}

/** Largest coordinates along each axis, either way. */
export function hullReach(points: readonly ReadonlyVec3[]): Vec3 {
  return points.reduce<Vec3>((m, p) => [Math.max(m[0], Math.abs(p[0])), Math.max(m[1], Math.abs(p[1])), Math.max(m[2], Math.abs(p[2]))], [0, 0, 0]);
}
export const hullRadius = (points: readonly ReadonlyVec3[]): number => points.reduce((r, p) => Math.max(r, Math.hypot(p[0], p[1], p[2])), 0);

// ---------------------------------------------------------------------------------------------------------------- for the shaders

/**
 * A record of vec4f, all of it numbers that a float holds exactly or well:
 *
 *     1       counts: vertices V, faces F, edges E, triangles T
 *     V       vertex, 0; in the first three the largest coordinate along x, y, z instead of the 0
 *     2 F     normal, offset;  first triangle, number of triangles, 0, 0
 *     E       a, b, left, right
 *     T       three vertices, face + what lies beyond its sides
 *
 * The triangles of a face are a fan about its first corner, so its loop is the first corner of the first, the second corner of each, and the
 * third corner of the last.
 *
 * Whoever wants the face of a triangle rounds its w down. Behind the point, six bits each, are for the renderer, which rounds the edges:
 * the faces across the first, second and third side, or NO_FACE where the side only divides the fan. There are at most 60 faces, so 24 bits hold it all.
 */
export const HULL_RECORD = { vertices: 1 } as const;
const NO_FACE = 63;
export const hullTriangles = (h: Hull): number => 2 * h.vertices.length - 4;
/** Size in vec4f. */
export const hullRecordSize = (h: Hull): number => 1 + h.vertices.length + 2 * h.faces.length + h.edges.length + hullTriangles(h);

/** The size of the largest record: with V vertices there are at most 3 V - 6 edges and 2 V - 4 faces, all of them triangles then. */
export const LARGEST_HULL = 1 + MOST_VERTICES + 3 * (2 * MOST_VERTICES - 4) + (3 * MOST_VERTICES - 6);

export function packHull(out: Float32Array, at: number, h: Hull): void {
  let o = at;
  const put = (x: number, y: number, z: number, w: number): void => { out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = w; o += 4; };
  put(h.vertices.length, h.faces.length, h.edges.length, hullTriangles(h));
  const reach = hullReach(h.vertices);
  h.vertices.forEach((p, i) => { put(...p, reach[i] ?? 0); });
  let first = 0;
  for (const f of h.faces) {
    put(...f.normal, f.offset);
    put(first, f.loop.length - 2, 0, 0);
    first += f.loop.length - 2;
  }
  for (const e of h.edges) put(e.a, e.b, e.left, e.right);
  const across = new Map(h.edges.flatMap((e) => [[`${e.a},${e.b}`, e.right], [`${e.b},${e.a}`, e.left]] as const));
  const beyond = (a: number, b: number): number => across.get(`${a},${b}`) ?? NO_FACE;
  h.faces.forEach(({ loop }, f) => {
    for (let k = 1; k + 1 < loop.length; k++) {
      const [a, b, c] = [loop[0]!, loop[k]!, loop[k + 1]!];
      put(a, b, c, f + beyond(a, b) / 64 + beyond(b, c) / 64 ** 2 + beyond(c, a) / 64 ** 3);
    }
  });
}
