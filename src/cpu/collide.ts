// Contact generation for boxes, spheres, capsules and planes.
//
// Convention (Eq. 15): the normal n points from A towards B and depth = n . (pA - pB), so depth > 0 means penetration.
// pA and pB are world-space witness points on the two surfaces. Contacts are also reported for gaps up to `margin`
// (depth > -margin), which lets the solver stop a fast body at the surface instead of inside it.
//
// Feature ids name the geometric features that meet (vertex, clipped edge, edge pair). They stay the same while two
// shapes rest on or slide over each other, so the solver can match contacts between steps for warm starting.

import type { Hull } from '../math/hull.ts';
import { collideConvex } from './convex.ts';

export const SOLID_BOX = 0;
export const SOLID_SPHERE = 1;
export const SOLID_CAPSULE = 2;
/** Half space y <= 0 of its own frame. */
export const SOLID_PLANE = 3;
/** Around local Y, with flat caps. This one and the hull are the business of convex.ts. */
export const SOLID_CYLINDER = 4;
export const SOLID_HULL = 5;
export type SolidKind = typeof SOLID_BOX | typeof SOLID_SPHERE | typeof SOLID_CAPSULE | typeof SOLID_PLANE | typeof SOLID_CYLINDER | typeof SOLID_HULL;

/** A collision shape placed in the world. */
export interface Solid {
  kind: SolidKind;
  /** World position of the shape's centre. */
  p: Float64Array;
  /** World rotation, row-major; column i is local axis i. */
  R: Float64Array;
  /** Box half extents; for a capsule, half[1] is the half length of its core segment (local Y), for a cylinder that of the whole. */
  half: Float64Array;
  /** Sphere, capsule and cylinder radius. */
  radius: number;
  /** Corners, faces and edges of a hull, in its own frame. */
  hull?: Hull;
}

export const MAX_CONTACTS = 4;

export class ContactSet {
  count = 0;
  /** Gap between the shapes along n, negative if they overlap. Known even if no contact point is left after clipping; Infinity beyond the margin. */
  gap = Infinity;
  readonly n = new Float64Array(3);
  readonly pA = new Float64Array(3 * MAX_CONTACTS);
  readonly pB = new Float64Array(3 * MAX_CONTACTS);
  readonly depth = new Float64Array(MAX_CONTACTS);
  readonly feature = new Uint32Array(MAX_CONTACTS);

  setNormal(x: number, y: number, z: number): void {
    this.n[0] = x;
    this.n[1] = y;
    this.n[2] = z;
  }

  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, feature: number): void {
    const i = this.count++;
    const o = 3 * i;
    const { n, pA, pB } = this;
    pA[o] = ax;
    pA[o + 1] = ay;
    pA[o + 2] = az;
    pB[o] = bx;
    pB[o + 1] = by;
    pB[o + 2] = bz;
    this.depth[i] = n[0] * (ax - bx) + n[1] * (ay - by) + n[2] * (az - bz);
    this.feature[i] = feature;
  }

  /** Exchanges the roles of A and B. */
  flip(): void {
    const { n, pA, pB } = this;
    n[0] = -n[0];
    n[1] = -n[1];
    n[2] = -n[2];
    for (let i = 0; i < 3 * this.count; i++) {
      const t = pA[i];
      pA[i] = pB[i];
      pB[i] = t;
    }
  }
}

/** Fills `out` with up to four contacts between a and b. Returns the number of contacts. */
export function collide(a: Solid, b: Solid, margin: number, out: ContactSet): number {
  out.count = 0;
  out.gap = Infinity;
  if (a.kind >= SOLID_CYLINDER || b.kind >= SOLID_CYLINDER) return collideConvex(a, b, margin, out);
  // Each routine below handles one order of the pair; the other order is the same contact with A and B exchanged.
  if (a.kind === SOLID_PLANE) {
    if (b.kind !== SOLID_PLANE) {
      solidPlane(b, a, margin, out);
      out.flip();
    }
  } else if (b.kind === SOLID_PLANE) {
    solidPlane(a, b, margin, out);
  } else if (a.kind === SOLID_BOX && b.kind === SOLID_BOX) {
    boxBox(a, b, margin, out);
  } else if (a.kind === SOLID_BOX) {
    roundBox(b, a, margin, out);
    out.flip();
  } else if (b.kind === SOLID_BOX) {
    roundBox(a, b, margin, out);
  } else {
    roundRound(a, b, margin, out);
  }
  return out.count;
}

// ---------------------------------------------------------------------------------------------------------------------
// Planes

const candidates = 8;
const cand = new Float64Array(3 * candidates);
const candDepth = new Float64Array(candidates);
const candFeature = new Uint32Array(candidates);
const chosen = new Int32Array(MAX_CONTACTS);

function solidPlane(a: Solid, plane: Solid, margin: number, out: ContactSet): void {
  // The plane's outward normal is its local +Y; the contact normal points from the solid into the plane.
  const nx = plane.R[1];
  const ny = plane.R[4];
  const nz = plane.R[7];
  out.setNormal(-nx, -ny, -nz);
  const height = (x: number, y: number, z: number): number =>
    nx * (x - plane.p[0]) + ny * (y - plane.p[1]) + nz * (z - plane.p[2]);
  const { p, R, half } = a;
  const reach = a.kind === SOLID_BOX
    ? Math.abs(nx * R[0] + ny * R[3] + nz * R[6]) * half[0] + Math.abs(nx * R[1] + ny * R[4] + nz * R[7]) * half[1] + Math.abs(nx * R[2] + ny * R[5] + nz * R[8]) * half[2]
    : Math.abs(nx * R[1] + ny * R[4] + nz * R[7]) * half[1] + a.radius;
  const gap = height(p[0], p[1], p[2]) - reach;
  if (gap > margin) return;
  out.gap = gap;
  if (a.kind === SOLID_BOX) {
    // If more than four corners are near enough, those of the face that looks at the plane most directly: they include the deepest corner and are as
    // far apart as the box allows. The far side would only take the place of a corner that can touch.
    const slope = [0, 1, 2].map((k) => nx * R[k] + ny * R[k + 3] + nz * R[k + 6]);
    let near = 0;
    for (let v = 0; v < 8; v++) {
      const rise = [0, 1, 2].reduce((sum, k) => sum + (v & (1 << k) ? half[k] : -half[k]) * slope[k], 0);
      if (gap + reach + rise <= margin) near++;
    }
    const steepest = slope.reduce((best, s, k) => (Math.abs(s) > Math.abs(slope[best]) ? k : best), 0);
    for (let v = 0; v < 8; v++) {
      if (near > 4 && (slope[steepest] > 0) === ((v & (1 << steepest)) !== 0)) continue;
      const sx = v & 1 ? half[0] : -half[0];
      const sy = v & 2 ? half[1] : -half[1];
      const sz = v & 4 ? half[2] : -half[2];
      const x = p[0] + R[0] * sx + R[1] * sy + R[2] * sz;
      const y = p[1] + R[3] * sx + R[4] * sy + R[5] * sz;
      const z = p[2] + R[6] * sx + R[7] * sy + R[8] * sz;
      const d = height(x, y, z);
      if (d <= margin) out.add(x, y, z, x - d * nx, y - d * ny, z - d * nz, v);
    }
    return;
  }
  const ends = a.kind === SOLID_CAPSULE ? 2 : 1;
  for (let e = 0; e < ends; e++) {
    const s = a.kind === SOLID_CAPSULE ? (e === 0 ? -half[1] : half[1]) : 0;
    const x = p[0] + R[1] * s;
    const y = p[1] + R[4] * s;
    const z = p[2] + R[7] * s;
    const d = height(x, y, z);
    if (d - a.radius > margin) continue;
    out.add(x - a.radius * nx, y - a.radius * ny, z - a.radius * nz, x - d * nx, y - d * ny, z - d * nz, e);
  }
}

/**
 * Picks at most four of the candidate points in `cand`: the deepest, the one farthest from it, then the points that
 * add the most area on either side of that line. Keeps the support polygon wide, so stacks do not wobble. Later
 * candidates must win by a clear amount, which stops the choice from flickering between equally good points.
 */
function reduce(count: number, nx: number, ny: number, nz: number): number {
  if (count <= MAX_CONTACTS) {
    for (let i = 0; i < count; i++) chosen[i] = i;
    return count;
  }
  let extent = 0;
  for (let i = 1; i < count; i++) {
    extent = Math.max(extent, Math.abs(cand[3 * i] - cand[0]), Math.abs(cand[3 * i + 1] - cand[1]), Math.abs(cand[3 * i + 2] - cand[2]));
  }
  let first = 0;
  for (let i = 1; i < count; i++) if (candDepth[i] > candDepth[first] + 1e-3 * extent) first = i;
  const fx = cand[3 * first];
  const fy = cand[3 * first + 1];
  const fz = cand[3 * first + 2];
  let second = first;
  let best = 0;
  for (let i = 0; i < count; i++) {
    const d = (cand[3 * i] - fx) ** 2 + (cand[3 * i + 1] - fy) ** 2 + (cand[3 * i + 2] - fz) ** 2;
    if (d > best * 1.02) {
      best = d;
      second = i;
    }
  }
  // Signed distance from the line first-second, measured in the contact plane.
  const ex = cand[3 * second] - fx;
  const ey = cand[3 * second + 1] - fy;
  const ez = cand[3 * second + 2] - fz;
  const sx = ny * ez - nz * ey;
  const sy = nz * ex - nx * ez;
  const sz = nx * ey - ny * ex;
  let left = -1;
  let right = -1;
  let hi = 1e-6 * best;
  let lo = -1e-6 * best;
  for (let i = 0; i < count; i++) {
    if (i === first || i === second) continue;
    const s = sx * (cand[3 * i] - fx) + sy * (cand[3 * i + 1] - fy) + sz * (cand[3 * i + 2] - fz);
    if (s > hi * 1.02) {
      hi = s;
      left = i;
    } else if (s < lo * 1.02) {
      lo = s;
      right = i;
    }
  }
  chosen[0] = first;
  let n = 1;
  if (second !== first) chosen[n++] = second;
  if (left >= 0) chosen[n++] = left;
  if (right >= 0) chosen[n++] = right;
  return n;
}

// ---------------------------------------------------------------------------------------------------------------------
// Spheres and capsules: a core point or segment swept by a radius

/** Closest parameters s, t in [-1, 1] of two segments c + s e. Handles points (e = 0) and parallel segments. */
const segST = new Float64Array(2);
function closestSegments(
  c1x: number, c1y: number, c1z: number, e1x: number, e1y: number, e1z: number,
  c2x: number, c2y: number, c2z: number, e2x: number, e2y: number, e2z: number,
): void {
  const rx = c1x - c2x;
  const ry = c1y - c2y;
  const rz = c1z - c2z;
  const a = e1x * e1x + e1y * e1y + e1z * e1z;
  const e = e2x * e2x + e2y * e2y + e2z * e2z;
  const b = e1x * e2x + e1y * e2y + e1z * e2z;
  const c = e1x * rx + e1y * ry + e1z * rz;
  const f = e2x * rx + e2y * ry + e2z * rz;
  const clamp = (v: number): number => (v < -1 ? -1 : v > 1 ? 1 : v);
  const denom = a * e - b * b;
  // For parallel segments any s works; s = 0 (the middle) is then corrected by the clamping of t below.
  let s = denom > 1e-12 * a * e ? clamp((b * f - c * e) / denom) : 0;
  let t = 0;
  if (e > 0) {
    t = clamp((b * s + f) / e);
    if (a > 0) s = clamp((b * t - c) / a);
  } else if (a > 0) {
    s = clamp(-c / a);
  }
  segST[0] = s;
  segST[1] = t;
}

function roundRound(a: Solid, b: Solid, margin: number, out: ContactSet): void {
  const la = a.kind === SOLID_CAPSULE ? a.half[1] : 0;
  const lb = b.kind === SOLID_CAPSULE ? b.half[1] : 0;
  const eax = a.R[1] * la;
  const eay = a.R[4] * la;
  const eaz = a.R[7] * la;
  const ebx = b.R[1] * lb;
  const eby = b.R[4] * lb;
  const ebz = b.R[7] * lb;
  closestSegments(a.p[0], a.p[1], a.p[2], eax, eay, eaz, b.p[0], b.p[1], b.p[2], ebx, eby, ebz);
  const s = segST[0];
  const t = segST[1];
  let nx = b.p[0] + t * ebx - a.p[0] - s * eax;
  let ny = b.p[1] + t * eby - a.p[1] - s * eay;
  let nz = b.p[2] + t * ebz - a.p[2] - s * eaz;
  const dist = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (dist - a.radius - b.radius > margin) return;
  out.gap = dist - a.radius - b.radius;
  if (dist > 1e-9) {
    nx /= dist;
    ny /= dist;
    nz /= dist;
  } else {
    // Cores touch: separate along their common perpendicular, or straight up if there is none.
    nx = eay * ebz - eaz * eby;
    ny = eaz * ebx - eax * ebz;
    nz = eax * eby - eay * ebx;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l > 1e-12) {
      nx /= l;
      ny /= l;
      nz /= l;
    } else {
      nx = 0;
      ny = 1;
      nz = 0;
    }
  }
  out.setNormal(nx, ny, nz);
  const emit = (sa: number, tb: number, feature: number): void => {
    out.add(
      a.p[0] + sa * eax + a.radius * nx, a.p[1] + sa * eay + a.radius * ny, a.p[2] + sa * eaz + a.radius * nz,
      b.p[0] + tb * ebx - b.radius * nx, b.p[1] + tb * eby - b.radius * ny, b.p[2] + tb * ebz - b.radius * nz,
      feature,
    );
  };
  if (la > 0 && lb > 0) {
    const cosine = (eax * ebx + eay * eby + eaz * ebz) / (la * lb);
    if (cosine * cosine > 0.99) {
      // Side by side: one contact at each end of the overlap, so that capsules can rest on each other.
      const mid = ((b.p[0] - a.p[0]) * eax + (b.p[1] - a.p[1]) * eay + (b.p[2] - a.p[2]) * eaz) / (la * la);
      const lo = Math.max(-1, mid - lb / la);
      const hi = Math.min(1, mid + lb / la);
      if (hi - lo > 0.05) {
        const toB = la / lb / cosine;
        const clamp = (v: number): number => (v < -1 ? -1 : v > 1 ? 1 : v);
        emit(lo, clamp((lo - mid) * toB), 1);
        emit(hi, clamp((hi - mid) * toB), 2);
        return;
      }
    }
  }
  emit(s, t, 0);
}

// Box against a sphere or capsule. Works in the box frame.
const breakpoints = new Float64Array(8);

/** Parameter t in [-1, 1] at which c + t e is closest to the box |x_i| <= h_i. */
function closestOnSegmentToBox(cx: number, cy: number, cz: number, ex: number, ey: number, ez: number, h: Float64Array): number {
  // The squared distance is convex and piecewise quadratic, so its derivative is an increasing piecewise linear
  // function whose kinks are the crossings of the slab planes. Find the piece that crosses zero.
  const slope = (t: number): number => {
    const x = cx + t * ex;
    const y = cy + t * ey;
    const z = cz + t * ez;
    return (
      ex * (x - Math.max(-h[0], Math.min(h[0], x))) + ey * (y - Math.max(-h[1], Math.min(h[1], y))) + ez * (z - Math.max(-h[2], Math.min(h[2], z)))
    );
  };
  let n = 0;
  const push = (t: number): void => {
    if (!(t > -1 && t < 1)) return;
    let i = n++;
    for (; i > 0 && breakpoints[i - 1] > t; i--) breakpoints[i] = breakpoints[i - 1];
    breakpoints[i] = t;
  };
  if (ex !== 0) {
    push((h[0] - cx) / ex);
    push((-h[0] - cx) / ex);
  }
  if (ey !== 0) {
    push((h[1] - cy) / ey);
    push((-h[1] - cy) / ey);
  }
  if (ez !== 0) {
    push((h[2] - cz) / ez);
    push((-h[2] - cz) / ez);
  }
  let t0 = -1;
  let g0 = slope(-1);
  if (g0 >= 0) return -1;
  for (let i = 0; i <= n; i++) {
    const t1 = i < n ? breakpoints[i] : 1;
    const g1 = slope(t1);
    if (g1 >= 0) return t0 + ((t1 - t0) * -g0) / (g1 - g0);
    t0 = t1;
    g0 = g1;
  }
  return 1;
}

const local = new Float64Array(3);
const localEdge = new Float64Array(3);
const localN = new Float64Array(3);
const point = new Float64Array(3);

function roundBox(a: Solid, box: Solid, margin: number, out: ContactSet): void {
  const B = box.R;
  const h = box.half;
  const len = a.kind === SOLID_CAPSULE ? a.half[1] : 0;
  const dx = a.p[0] - box.p[0];
  const dy = a.p[1] - box.p[1];
  const dz = a.p[2] - box.p[2];
  const c = local;
  const e = localEdge;
  for (let i = 0; i < 3; i++) {
    c[i] = B[i] * dx + B[i + 3] * dy + B[i + 6] * dz;
    e[i] = len * (B[i] * a.R[1] + B[i + 3] * a.R[4] + B[i + 6] * a.R[7]);
  }
  const t = len > 0 ? closestOnSegmentToBox(c[0], c[1], c[2], e[0], e[1], e[2], h) : 0;
  let dist2 = 0;
  // localN points out of the box towards the round shape.
  for (let i = 0; i < 3; i++) {
    const x = c[i] + t * e[i];
    localN[i] = x - Math.max(-h[i], Math.min(h[i], x));
    dist2 += localN[i] * localN[i];
  }
  const dist = Math.sqrt(dist2);
  if (dist - a.radius > margin) return;

  let face = -1;
  if (dist > 1e-9) {
    for (let i = 0; i < 3; i++) localN[i] /= dist;
    // A capsule straight above a face has a contact at both ends, so that one that lands on its tip does not swing the other through the face. So has one that
    // lies on it and reaches over the edge. Everything else touches at the closest point.
    for (let i = 0; i < 3; i++) {
      const along = Math.abs(localN[i]);
      if (len > 0 && (along === 1 || (along > 0.995 && Math.abs(e[i]) < 0.1 * len))) face = i;
    }
  } else {
    face = deepestAxis(c, e, h);
  }
  // The part of the segment above the face.
  let lo = -1;
  let hi = 1;
  if (face >= 0 && len > 0) {
    for (let i = 0; i < 3; i++) {
      if (i === face || e[i] === 0) continue;
      const u = (-h[i] - c[i]) / e[i];
      const v = (h[i] - c[i]) / e[i];
      lo = Math.max(lo, Math.min(u, v));
      hi = Math.min(hi, Math.max(u, v));
    }
    if (hi - lo <= 0.05 && dist > 1e-9) face = -1;
  }

  const emit = (s: number, feature: number): void => {
    // Core point, then its projection along the normal onto the box face (or the closest point for a rounded corner).
    let sep = dist;
    if (face >= 0) sep = localN[face] * (c[face] + s * e[face]) - h[face];
    else if (dist <= 1e-9) sep = edgeSeparation;
    if (sep - a.radius > margin) return;
    const n = out.n;
    const x = a.p[0] + s * len * a.R[1];
    const y = a.p[1] + s * len * a.R[4];
    const z = a.p[2] + s * len * a.R[7];
    out.add(
      x + a.radius * n[0], y + a.radius * n[1], z + a.radius * n[2],
      x + sep * n[0], y + sep * n[1], z + sep * n[2],
      feature,
    );
  };
  if (face >= 0) {
    const sign = localN[face] >= 0 ? 1 : -1;
    localN[0] = localN[1] = localN[2] = 0;
    localN[face] = sign;
  }
  out.gap = (face >= 0 ? localN[face] * (c[face] + t * e[face]) - h[face] : dist > 1e-9 ? dist : edgeSeparation) - a.radius;
  // World normal from the round shape into the box.
  out.setNormal(
    -(B[0] * localN[0] + B[1] * localN[1] + B[2] * localN[2]),
    -(B[3] * localN[0] + B[4] * localN[1] + B[5] * localN[2]),
    -(B[6] * localN[0] + B[7] * localN[1] + B[8] * localN[2]),
  );
  if (face >= 0 && len > 0 && hi - lo > 0.05) {
    emit(lo, 1);
    emit(hi, 2);
    return;
  }
  emit(face < 0 && dist <= 1e-9 ? edgeParameter : t, 0);
}

let edgeSeparation = 0;
let edgeParameter = 0;

/**
 * The core of the round shape reaches into the box. Finds the direction of least penetration among the face normals and,
 * for a segment, the cross products with the box edges. Writes localN; returns the face axis or -1 for an edge.
 */
function deepestAxis(c: Float64Array, e: Float64Array, h: Float64Array): number {
  let face = 0;
  let best = -Infinity;
  for (let i = 0; i < 3; i++) {
    // Separation of a segment from a face: its lowest point against the face plane.
    const s = Math.abs(c[i]) - Math.abs(e[i]) - h[i];
    if (s > best + 1e-9) {
      best = s;
      face = i;
    }
  }
  let edge = -1;
  let ex = 0;
  let ey = 0;
  let ez = 0;
  const len2 = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
  for (let i = 0; i < 3; i++) {
    // axis i cross e
    let x = i === 0 ? 0 : i === 1 ? e[2] : -e[1];
    let y = i === 0 ? -e[2] : i === 1 ? 0 : e[0];
    let z = i === 0 ? e[1] : i === 1 ? -e[0] : 0;
    const l2 = x * x + y * y + z * z;
    if (l2 < 1e-4 * len2 || l2 === 0) continue;
    let k = 1 / Math.sqrt(l2);
    const along = x * c[0] + y * c[1] + z * c[2];
    if (along < 0) k = -k;
    x *= k;
    y *= k;
    z *= k;
    const s = Math.abs(along * k) - Math.abs(x) * h[0] - Math.abs(y) * h[1] - Math.abs(z) * h[2];
    if (s > best + 0.05 * Math.abs(best) + 1e-6) {
      best = s;
      edge = i;
      ex = x;
      ey = y;
      ez = z;
    }
  }
  if (edge < 0) {
    localN[0] = localN[1] = localN[2] = 0;
    localN[face] = c[face] >= 0 ? 1 : -1;
    return face;
  }
  localN[0] = ex;
  localN[1] = ey;
  localN[2] = ez;
  // Middle of the supporting box edge, then the closest point of the segment to that edge.
  for (let i = 0; i < 3; i++) point[i] = i === edge ? 0 : localN[i] >= 0 ? h[i] : -h[i];
  closestSegments(
    c[0], c[1], c[2], e[0], e[1], e[2],
    point[0], point[1], point[2], edge === 0 ? h[0] : 0, edge === 1 ? h[1] : 0, edge === 2 ? h[2] : 0,
  );
  edgeParameter = segST[0];
  edgeSeparation = best;
  return -1;
}

// ---------------------------------------------------------------------------------------------------------------------
// Box against box

const relative = new Float64Array(9); // A^T B
const absolute = new Float64Array(9);
const poly = new Float64Array(3 * 16);
const polyNext = new Float64Array(3 * 16);
const polyEdge = new Int32Array(16);
const polyEdgeNext = new Int32Array(16);

function boxBox(a: Solid, b: Solid, margin: number, out: ContactSet): void {
  const A = a.R;
  const B = b.R;
  const ha = a.half;
  const hb = b.half;
  const dx = b.p[0] - a.p[0];
  const dy = b.p[1] - a.p[1];
  const dz = b.p[2] - a.p[2];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const r = A[i] * B[j] + A[i + 3] * B[j + 3] + A[i + 6] * B[j + 6];
      relative[3 * i + j] = r;
      absolute[3 * i + j] = Math.abs(r);
    }
  }
  // Offset between centres in each frame.
  const ta0 = A[0] * dx + A[3] * dy + A[6] * dz;
  const ta1 = A[1] * dx + A[4] * dy + A[7] * dz;
  const ta2 = A[2] * dx + A[5] * dy + A[8] * dz;
  // Contacts between two faces are far more stable than edge contacts or a flip of the reference face, so another axis
  // must be better by this much before it replaces the current one.
  const bias = 0.01 * Math.min(ha[0], ha[1], ha[2], hb[0], hb[1], hb[2]);
  const beats = (s: number, best: number): boolean => s > best + 0.05 * Math.abs(best) + bias;

  let axis = -1; // 0..2 face of A, 3..5 face of B, 6..14 edge pair
  let best = -Infinity;
  for (let i = 0; i < 3; i++) {
    const t = i === 0 ? ta0 : i === 1 ? ta1 : ta2;
    const s = Math.abs(t) - ha[i] - hb[0] * absolute[3 * i] - hb[1] * absolute[3 * i + 1] - hb[2] * absolute[3 * i + 2];
    if (s > margin) return;
    if (axis < 0 || s > best) {
      best = s;
      axis = i;
    }
  }
  let bestB = -Infinity;
  let axisB = 3;
  for (let j = 0; j < 3; j++) {
    const t = B[j] * dx + B[j + 3] * dy + B[j + 6] * dz;
    const s = Math.abs(t) - hb[j] - ha[0] * absolute[j] - ha[1] * absolute[j + 3] - ha[2] * absolute[j + 6];
    if (s > margin) return;
    if (s > bestB) {
      bestB = s;
      axisB = 3 + j;
    }
  }
  if (beats(bestB, best)) {
    best = bestB;
    axis = axisB;
  }
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const bestFace = best;
  const faceAxis = axis;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      // World axis a_i x b_j. Nearly parallel edges add nothing that the faces do not already cover.
      const x = A[i + 3] * B[j + 6] - A[i + 6] * B[j + 3];
      const y = A[i + 6] * B[j] - A[i] * B[j + 6];
      const z = A[i] * B[j + 3] - A[i + 3] * B[j];
      const l2 = x * x + y * y + z * z;
      if (l2 < 1e-4) continue;
      const inv = 1 / Math.sqrt(l2);
      const i1 = (i + 1) % 3;
      const i2 = (i + 2) % 3;
      const j1 = (j + 1) % 3;
      const j2 = (j + 2) % 3;
      const reach =
        ha[i1] * absolute[3 * i2 + j] + ha[i2] * absolute[3 * i1 + j] + hb[j1] * absolute[3 * i + j2] + hb[j2] * absolute[3 * i + j1];
      const t = x * dx + y * dy + z * dz;
      const s = (Math.abs(t) - reach) * inv;
      if (s > margin) return;
      if (beats(s, bestFace) && s > best) {
        best = s;
        axis = 6 + 3 * i + j;
        const k = t < 0 ? -inv : inv;
        nx = x * k;
        ny = y * k;
        nz = z * k;
      }
    }
  }
  out.gap = best;
  if (axis >= 6) {
    if (edgeEdge(a, b, axis - 6, nx, ny, nz, margin, out)) return;
    // The nearest points lie beyond the ends of the edges, so the pair is separated by a face region after all.
    axis = faceAxis;
    out.gap = bestFace;
  }
  if (axis < 3) faceClip(a, b, axis, 0, margin, out);
  else {
    faceClip(b, a, axis - 3, 1, margin, out);
    out.flip();
  }
}

function edgeEdge(a: Solid, b: Solid, pair: number, nx: number, ny: number, nz: number, margin: number, out: ContactSet): boolean {
  const i = Math.floor(pair / 3);
  const j = pair % 3;
  // Middle of A's edge that lies farthest along n, and of B's edge that lies farthest along -n.
  let ax = a.p[0];
  let ay = a.p[1];
  let az = a.p[2];
  let bx = b.p[0];
  let by = b.p[1];
  let bz = b.p[2];
  let feature = 0x1000 | (pair << 4);
  for (let k = 0; k < 3; k++) {
    if (k !== i) {
      const up = a.R[k] * nx + a.R[k + 3] * ny + a.R[k + 6] * nz > 0;
      const s = up ? a.half[k] : -a.half[k];
      if (up) feature |= k === (i + 1) % 3 ? 1 : 2;
      ax += s * a.R[k];
      ay += s * a.R[k + 3];
      az += s * a.R[k + 6];
    }
    if (k !== j) {
      const up = b.R[k] * nx + b.R[k + 3] * ny + b.R[k + 6] * nz < 0;
      const s = up ? b.half[k] : -b.half[k];
      if (up) feature |= k === (j + 1) % 3 ? 4 : 8;
      bx += s * b.R[k];
      by += s * b.R[k + 3];
      bz += s * b.R[k + 6];
    }
  }
  const la = a.half[i];
  const lb = b.half[j];
  closestSegments(
    ax, ay, az, la * a.R[i], la * a.R[i + 3], la * a.R[i + 6],
    bx, by, bz, lb * b.R[j], lb * b.R[j + 3], lb * b.R[j + 6],
  );
  const s = segST[0] * la;
  const t = segST[1] * lb;
  ax += s * a.R[i];
  ay += s * a.R[i + 3];
  az += s * a.R[i + 6];
  bx += t * b.R[j];
  by += t * b.R[j + 3];
  bz += t * b.R[j + 6];
  const depth = nx * (ax - bx) + ny * (ay - by) + nz * (az - bz);
  const lx = ax - bx - depth * nx;
  const ly = ay - by - depth * ny;
  const lz = az - bz - depth * nz;
  const lateral = 1e-3 * Math.min(la, lb);
  if (lx * lx + ly * ly + lz * lz > lateral * lateral || depth < -margin) return false;
  out.setNormal(nx, ny, nz);
  out.add(ax, ay, az, bx, by, bz, feature);
  return true;
}

/** Contacts between face `axis` of `ref` and the most opposed face of `inc`; the normal points out of `ref`. */
function faceClip(ref: Solid, inc: Solid, axis: number, refIsB: number, margin: number, out: ContactSet): void {
  const R = ref.R;
  const I = inc.R;
  const sign = R[axis] * (inc.p[0] - ref.p[0]) + R[axis + 3] * (inc.p[1] - ref.p[1]) + R[axis + 6] * (inc.p[2] - ref.p[2]) < 0 ? -1 : 1;
  const nx = sign * R[axis];
  const ny = sign * R[axis + 3];
  const nz = sign * R[axis + 6];
  out.setNormal(nx, ny, nz);

  let incAxis = 0;
  let incDot = 0;
  for (let k = 0; k < 3; k++) {
    const d = I[k] * nx + I[k + 3] * ny + I[k + 6] * nz;
    if (Math.abs(d) > Math.abs(incDot) + 1e-6) {
      incDot = d;
      incAxis = k;
    }
  }
  const incSign = incDot > 0 ? -1 : 1;
  const iu = (incAxis + 1) % 3;
  const iv = (incAxis + 2) % 3;
  const u = (axis + 1) % 3;
  const v = (axis + 2) % 3;

  // The incident face as a polygon in the reference frame: (along u, along v, height above the reference face).
  const cx = inc.p[0] + incSign * inc.half[incAxis] * I[incAxis] - ref.p[0];
  const cy = inc.p[1] + incSign * inc.half[incAxis] * I[incAxis + 3] - ref.p[1];
  const cz = inc.p[2] + incSign * inc.half[incAxis] * I[incAxis + 6] - ref.p[2];
  let count = 4;
  for (let k = 0; k < 4; k++) {
    const su = k === 0 || k === 3 ? -inc.half[iu] : inc.half[iu];
    const sv = k < 2 ? -inc.half[iv] : inc.half[iv];
    const x = cx + su * I[iu] + sv * I[iv];
    const y = cy + su * I[iu + 3] + sv * I[iv + 3];
    const z = cz + su * I[iu + 6] + sv * I[iv + 6];
    poly[3 * k] = x * R[u] + y * R[u + 3] + z * R[u + 6];
    poly[3 * k + 1] = x * R[v] + y * R[v + 3] + z * R[v + 6];
    poly[3 * k + 2] = x * nx + y * ny + z * nz - ref.half[axis];
    // polyEdge[k] names the edge from vertex k to vertex k + 1: 0..3 incident edges, 4..7 side planes.
    polyEdge[k] = k;
  }
  // The side planes are moved out by a hair. Aligned boxes of equal size would otherwise clip exactly at their corners,
  // and rounding would change the feature ids from step to step.
  for (let plane = 0; plane < 4; plane++) {
    const coord = plane & 1;
    const s = plane < 2 ? 1 : -1;
    const limit = ref.half[coord === 0 ? u : v] * 1.001;
    let m = 0;
    for (let k = 0; k < count; k++) {
      const q = (k + 1) % count;
      const dk = s * poly[3 * k + coord] - limit;
      const dq = s * poly[3 * q + coord] - limit;
      if (dk <= 0) {
        polyNext[3 * m] = poly[3 * k];
        polyNext[3 * m + 1] = poly[3 * k + 1];
        polyNext[3 * m + 2] = poly[3 * k + 2];
        polyEdgeNext[m++] = polyEdge[k];
      }
      if (dk <= 0 !== dq <= 0) {
        const f = dk / (dk - dq);
        for (let c = 0; c < 3; c++) polyNext[3 * m + c] = poly[3 * k + c] + f * (poly[3 * q + c] - poly[3 * k + c]);
        // Leaving the slab: the next edge runs along the side plane. Entering: it continues along the old edge.
        polyEdgeNext[m++] = dk <= 0 ? 4 + plane : polyEdge[k];
      }
    }
    count = m;
    for (let k = 0; k < 3 * count; k++) poly[k] = polyNext[k];
    for (let k = 0; k < count; k++) polyEdge[k] = polyEdgeNext[k];
  }

  // A vertex is named by the two edges that meet there, plus the faces involved.
  const faces = (refIsB << 12) | (axis << 10) | ((sign > 0 ? 1 : 0) << 9) | (incAxis << 7) | ((incSign > 0 ? 1 : 0) << 6);
  let kept = 0;
  for (let k = 0; k < count; k++) {
    const height = poly[3 * k + 2];
    if (height > margin || kept === candidates) continue;
    const pu = poly[3 * k];
    const pv = poly[3 * k + 1];
    const lift = height + ref.half[axis];
    cand[3 * kept] = ref.p[0] + pu * R[u] + pv * R[v] + lift * nx;
    cand[3 * kept + 1] = ref.p[1] + pu * R[u + 3] + pv * R[v + 3] + lift * ny;
    cand[3 * kept + 2] = ref.p[2] + pu * R[u + 6] + pv * R[v + 6] + lift * nz;
    candDepth[kept] = -height;
    candFeature[kept++] = 0x2000 | (faces << 6) | (polyEdge[(k + count - 1) % count] << 3) | polyEdge[k];
  }
  const total = reduce(kept, nx, ny, nz);
  for (let i = 0; i < total; i++) {
    const c = chosen[i];
    const x = cand[3 * c];
    const y = cand[3 * c + 1];
    const z = cand[3 * c + 2];
    const d = candDepth[c];
    out.add(x + d * nx, y + d * ny, z + d * nz, x, y, z, candFeature[c]);
  }
}
