// Contacts of cylinders and convex hulls, with each other and with everything else. src/gpu/wgsl/late/convex*.wgsl does the same in the same order.
//
// The normal is the direction in which the two shapes are furthest apart, or overlap least. Which directions can be that one follows from the
// features that may meet: a face with anything, two edges, the side of a cylinder with an edge or a corner, its rim with an edge, and so on. For
// each such pair of features there is one candidate, and for every candidate the separation is measured on the whole shapes. A candidate that
// is a little off, as the iterations for the rims may leave it, thus costs a little accuracy and can never let two shapes pass through each
// other.
//
// Points come from the features that support the shapes along the normal: a polygon, a disc, the line along the side of a cylinder or
// the core of a capsule, or a point.
//
// All positions are relative to the centre of A. A normal points from the first shape to the second.
import { convexHull, type Hull } from '../math/hull.ts';
import { MAX_CONTACTS, SOLID_BOX, SOLID_CAPSULE, SOLID_CYLINDER, SOLID_HULL, SOLID_PLANE, type ContactSet, type Solid } from './solid.ts';

/** How much further a cap may reach on one side than in its middle and still count as lying flat, metres. */
const FLAT = 5e-4;
/** Up to this sine (squared) a cylinder or capsule runs along an edge or another cylinder. */
const ALONG = 0.005;
/** Rounds of the search for the closest points of a rim and an edge, an axis or another rim. */
const ROUNDS = 5;
/** Halvings of the core of a capsule to find its point closest to a cylinder. */
const BISECTIONS = 14;

/** Corners in the order of the bits of their index. */
const CUBE = convexHull(Array.from({ length: 8 }, (_, i) => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1] as const));

/** A shape placed relative to the centre of A. What a kind does not have is left alone. */
class View {
  /** Polyhedron; otherwise a cylinder (flat = true) or a core with a radius around it. */
  poly = false;
  flat = false;
  hull: Hull = CUBE;
  /** Corners, face normals, and the offsets of the faces. */
  readonly v = new Float64Array(3 * 32);
  readonly n = new Float64Array(3 * 60);
  readonly d = new Float64Array(60);
  c0 = 0; c1 = 0; c2 = 0;
  /** Unit axis, half length along it, radius. */
  a0 = 0; a1 = 1; a2 = 0;
  h = 0;
  r = 0;
  /** Two directions fixed in the body, across the axis. */
  readonly e = new Float64Array(6);
  size = 0;

  place(s: Solid, c0: number, c1: number, c2: number): void {
    const { R, half } = s;
    this.c0 = c0; this.c1 = c1; this.c2 = c2;
    this.poly = s.kind === SOLID_BOX || s.kind === SOLID_HULL;
    this.flat = s.kind === SOLID_CYLINDER;
    if (!this.poly) {
      this.a0 = R[1]; this.a1 = R[4]; this.a2 = R[7];
      this.h = this.flat || s.kind === SOLID_CAPSULE ? half[1] : 0;
      this.r = s.radius;
      this.e[0] = R[0]; this.e[1] = R[3]; this.e[2] = R[6];
      this.e[3] = R[2]; this.e[4] = R[5]; this.e[5] = R[8];
      this.size = this.flat ? Math.min(this.r, this.h) : this.r;
      return;
    }
    const box = s.kind === SOLID_BOX, hull = (this.hull = box ? CUBE : s.hull!), { v, n, d } = this;
    this.size = Math.min(half[0], half[1], half[2]);
    hull.vertices.forEach((p, i) => {
      const x = box ? p[0] * half[0] : p[0], y = box ? p[1] * half[1] : p[1], z = box ? p[2] * half[2] : p[2];
      v[3 * i] = c0 + R[0] * x + R[1] * y + R[2] * z;
      v[3 * i + 1] = c1 + R[3] * x + R[4] * y + R[5] * z;
      v[3 * i + 2] = c2 + R[6] * x + R[7] * y + R[8] * z;
    });
    hull.faces.forEach(({ normal: m, offset }, f) => {
      const x = R[0] * m[0] + R[1] * m[1] + R[2] * m[2], y = R[3] * m[0] + R[4] * m[1] + R[5] * m[2], z = R[6] * m[0] + R[7] * m[1] + R[8] * m[2];
      n[3 * f] = x; n[3 * f + 1] = y; n[3 * f + 2] = z;
      d[f] = (box ? Math.abs(m[0]) * half[0] + Math.abs(m[1]) * half[1] + Math.abs(m[2]) * half[2] : offset) + x * c0 + y * c1 + z * c2;
    });
  }

  /** The most that n . x becomes on the shape, for a unit vector n. */
  reach(x: number, y: number, z: number): number {
    if (this.poly) {
      const { v } = this, count = 3 * this.hull.vertices.length;
      let most = -Infinity;
      for (let i = 0; i < count; i += 3) most = Math.max(most, x * v[i] + y * v[i + 1] + z * v[i + 2]);
      return most;
    }
    const t = x * this.a0 + y * this.a1 + z * this.a2;
    return x * this.c0 + y * this.c1 + z * this.c2 + Math.abs(t) * this.h + this.r * (this.flat ? Math.sqrt(Math.max(0, 1 - t * t)) : 1);
  }
}

const viewA = new View(), viewB = new View();

/** How a normal was found, which decides how the points are. */
type Way = 0 | 1 | 2 | 3;
/** SIDE: the side of something round, which may lie along the other. RIM: one point, for certain. */
const FACE: Way = 0, EDGES: Way = 1, SIDE: Way = 2, RIM: Way = 3;
/** The best normal so far, with its handicap, and where the shapes touch if that is a single point. */
const best = {
  score: 0, separation: 0, x: 0, y: 0, z: 0, way: FACE as Way,
  /** Face: 0 on the first shape, 1 on the second, and its index. Edges: one on each. */
  owner: 0, i: 0, j: 0,
  p: new Float64Array(3), q: new Float64Array(3),
};
let gap = 0;
let apart = false;
/** Set for a second look at a pair, when nothing lies over the face that was chosen first. */
let noFaces = false;

function offer(s: number, handicap: number, x: number, y: number, z: number, way: Way): boolean {
  if (noFaces && way === FACE) return false;
  if (s > gap) apart = true;
  if (!(s - handicap > best.score)) return false;
  best.score = s - handicap;
  best.separation = s;
  best.x = x; best.y = y; best.z = z;
  best.way = way;
  return true;
}

const separation = (a: View, b: View, x: number, y: number, z: number): number => -b.reach(-x, -y, -z) - a.reach(x, y, z);

const p = new Float64Array(3), q = new Float64Array(3);
/** Offers the unit vector along (x, y, z), with p on the first shape and q on the second as the points that touch. `most`: never more than this. */
function offerPoint(a: View, b: View, handicap: number, x: number, y: number, z: number, way: Way = SIDE): void {
  const l = Math.hypot(x, y, z);
  if (!(l > 1e-12)) return;
  x /= l; y /= l; z /= l;
  // p and q belong to the shapes, so these cannot be further apart than the points are.
  if (x * (q[0] - p[0]) + y * (q[1] - p[1]) + z * (q[2] - p[2]) - handicap <= best.score) return;
  if (offer(separation(a, b, x, y, z), handicap, x, y, z, way)) {
    best.p.set(p);
    best.q.set(q);
  }
}

/** Closest parameters s, t in [-1, 1] on two segments c + s e. The middle of the overlap when they are parallel. */
const st = new Float64Array(2);
const clamp = (x: number): number => (x < -1 ? -1 : x > 1 ? 1 : x);
function closest(rx: number, ry: number, rz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number): void {
  // r = centre of the first minus centre of the second
  const a = ax * ax + ay * ay + az * az, e = bx * bx + by * by + bz * bz, b = ax * bx + ay * by + az * bz;
  const c = ax * rx + ay * ry + az * rz, f = bx * rx + by * ry + bz * rz, det = a * e - b * b;
  let s = 0, t = 0;
  if (det > 1e-6 * a * e) s = clamp((b * f - c * e) / det);
  else if (a > 0) {
    const mid = -c / a, wide = Math.sqrt(e / a), lo = Math.max(-1, mid - wide), hi = Math.min(1, mid + wide);
    s = lo <= hi ? (lo + hi) / 2 : clamp(mid);
  }
  if (e > 0) {
    t = clamp((b * s + f) / e);
    if (a > 0 && det > 1e-6 * a * e) s = clamp((b * t - c) / a);
  }
  st[0] = s;
  st[1] = t;
}

/** The two ends of an edge: middle and half of it. */
const edgeMid = new Float64Array(3), edgeHalf = new Float64Array(3);
function readEdge(v: View, e: number): void {
  const { a, b } = v.hull.edges[e];
  for (let k = 0; k < 3; k++) {
    edgeMid[k] = 0.5 * (v.v[3 * a + k] + v.v[3 * b + k]);
    edgeHalf[k] = 0.5 * (v.v[3 * b + k] - v.v[3 * a + k]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Directions

function facesOfB(a: View, b: View, handicap: number): void {
  const { n, d } = b;
  for (let f = 0; f < b.hull.faces.length && !apart; f++) {
    const x = -n[3 * f], y = -n[3 * f + 1], z = -n[3 * f + 2];
    if (offer(-d[f] - a.reach(x, y, z), handicap, x, y, z, FACE)) { best.owner = 1; best.i = f; }
  }
}

function polyPoly(a: View, b: View, tolerance: number): void {
  for (let f = 0; f < a.hull.faces.length && !apart; f++) {
    const x = a.n[3 * f], y = a.n[3 * f + 1], z = a.n[3 * f + 2];
    if (offer(-b.reach(-x, -y, -z) - a.d[f], 0, x, y, z, FACE)) { best.owner = 0; best.i = f; }
  }
  facesOfB(a, b, 0.5 * tolerance);
  if (apart) return;
  // Two edges make a face of the difference of the shapes where the arcs between the normals beside them cross.
  for (const [i, ea] of a.hull.edges.entries()) {
    const ax = a.v[3 * ea.b] - a.v[3 * ea.a], ay = a.v[3 * ea.b + 1] - a.v[3 * ea.a + 1], az = a.v[3 * ea.b + 2] - a.v[3 * ea.a + 2];
    const l = 3 * ea.left, r = 3 * ea.right, lx = a.n[l], ly = a.n[l + 1], lz = a.n[l + 2], rx = a.n[r], ry = a.n[r + 1], rz = a.n[r + 2];
    for (const [j, eb] of b.hull.edges.entries()) {
      const bl = 3 * eb.left, br = 3 * eb.right;
      const c = b.n[bl] * ax + b.n[bl + 1] * ay + b.n[bl + 2] * az, d = b.n[br] * ax + b.n[br + 1] * ay + b.n[br + 2] * az;
      if (c * d >= 0) continue;
      const bx = b.v[3 * eb.b] - b.v[3 * eb.a], by = b.v[3 * eb.b + 1] - b.v[3 * eb.a + 1], bz = b.v[3 * eb.b + 2] - b.v[3 * eb.a + 2];
      const u = lx * bx + ly * by + lz * bz, w = rx * bx + ry * by + rz * bz;
      if (u * w >= 0 || c * w >= 0) continue;
      let x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx;
      const l2 = x * x + y * y + z * z;
      if (l2 < 2.5e-5 * (ax * ax + ay * ay + az * az) * (bx * bx + by * by + bz * bz)) continue;
      const k = (x * (lx + rx) + y * (ly + ry) + z * (lz + rz) < 0 ? -1 : 1) / Math.sqrt(l2);
      x *= k; y *= k; z *= k;
      const s = x * (b.v[3 * eb.a] - a.v[3 * ea.a]) + y * (b.v[3 * eb.a + 1] - a.v[3 * ea.a + 1]) + z * (b.v[3 * eb.a + 2] - a.v[3 * ea.a + 2]);
      if (offer(s, tolerance, x, y, z, EDGES)) { best.i = i; best.j = j; }
      if (apart) return;
    }
  }
}

/** The side of a cylinder, or a core with its radius, against the edges of a polyhedron. */
function sideAgainstEdges(a: View, b: View, handicap: number): void {
  const { a0, a1, a2, r } = a;
  for (const { a: i, b: j, left, right } of b.hull.edges) {
    const l = b.n[3 * left] * a0 + b.n[3 * left + 1] * a1 + b.n[3 * left + 2] * a2, m = b.n[3 * right] * a0 + b.n[3 * right + 1] * a1 + b.n[3 * right + 2] * a2;
    if (l * m >= 0) continue; // no direction across the axis has this edge in front
    // The normal between those of the two faces that is across the axis. Its length is no matter of the edge, however short that is.
    let x = b.n[3 * left] * m - b.n[3 * right] * l, y = b.n[3 * left + 1] * m - b.n[3 * right + 1] * l, z = b.n[3 * left + 2] * m - b.n[3 * right + 2] * l;
    const k = (m > 0 ? -1 : 1) / Math.hypot(x, y, z);
    x *= k; y *= k; z *= k;
    const s = x * (b.v[3 * i] - a.c0) + y * (b.v[3 * i + 1] - a.c1) + z * (b.v[3 * i + 2] - a.c2) - r;
    if (!offer(s, handicap, x, y, z, SIDE)) continue;
    if (apart) return;
    const mx = 0.5 * (b.v[3 * i] + b.v[3 * j]), my = 0.5 * (b.v[3 * i + 1] + b.v[3 * j + 1]), mz = 0.5 * (b.v[3 * i + 2] + b.v[3 * j + 2]);
    const hx = b.v[3 * j] - mx, hy = b.v[3 * j + 1] - my, hz = b.v[3 * j + 2] - mz;
    closest(a.c0 + r * x - mx, a.c1 + r * y - my, a.c2 + r * z - mz, a.h * a0, a.h * a1, a.h * a2, hx, hy, hz);
    const along = st[0] * a.h, t = st[1];
    best.p[0] = a.c0 + r * x + along * a0; best.p[1] = a.c1 + r * y + along * a1; best.p[2] = a.c2 + r * z + along * a2;
    best.q[0] = mx + t * hx; best.q[1] = my + t * hy; best.q[2] = mz + t * hz;
  }
}

/** A point of the rim around the cap at `end` = -1 or 1, in the direction w across the axis, and the direction of the rim there. */
const rimP = new Float64Array(3), rimT = new Float64Array(3), rimW = new Float64Array(3);
function onRim(a: View, end: number, x: number, y: number, z: number): boolean {
  const cx = a.c0 + end * a.h * a.a0, cy = a.c1 + end * a.h * a.a1, cz = a.c2 + end * a.h * a.a2;
  x -= cx; y -= cy; z -= cz;
  const t = x * a.a0 + y * a.a1 + z * a.a2;
  x -= t * a.a0; y -= t * a.a1; z -= t * a.a2;
  const l = Math.hypot(x, y, z);
  if (!(l > 1e-6 * a.r)) return false;
  x /= l; y /= l; z /= l;
  rimW[0] = x; rimW[1] = y; rimW[2] = z;
  rimP[0] = cx + a.r * x; rimP[1] = cy + a.r * y; rimP[2] = cz + a.r * z;
  rimT[0] = a.a1 * z - a.a2 * y; rimT[1] = a.a2 * x - a.a0 * z; rimT[2] = a.a0 * y - a.a1 * x;
  return true;
}

/**
 * Closest points of a rim and a segment m + t h, by replacing the rim with its tangent again and again. Starts at the parameter t; leaves the
 * point of the rim in rimP and returns the parameter on the segment, or NaN.
 */
function rimToSegment(a: View, end: number, mx: number, my: number, mz: number, hx: number, hy: number, hz: number, t: number): number {
  const h2 = hx * hx + hy * hy + hz * hz;
  for (let round = 0; round < ROUNDS; round++) {
    if (!onRim(a, end, mx + t * hx, my + t * hy, mz + t * hz)) return NaN;
    if (h2 === 0) return t;
    const rx = mx - rimP[0], ry = my - rimP[1], rz = mz - rimP[2];
    const b = hx * rimT[0] + hy * rimT[1] + hz * rimT[2], along = hx * rx + hy * ry + hz * rz, across = rimT[0] * rx + rimT[1] * ry + rimT[2] * rz;
    const det = h2 - b * b;
    // Along the tangent the rim bends away, so the point stays where it is closest to the present one.
    t = clamp(det > 1e-3 * h2 ? (b * across - along) / det : -along / h2);
  }
  return onRim(a, end, mx + t * hx, my + t * hy, mz + t * hz) ? t : NaN;
}

function rimsAgainstEdges(a: View, b: View, handicap: number): void {
  for (let end = -1; end <= 1; end += 2) {
    const cx = a.c0 + end * a.h * a.a0, cy = a.c1 + end * a.h * a.a1, cz = a.c2 + end * a.h * a.a2;
    for (let e = 0; e < b.hull.edges.length && !apart; e++) {
      readEdge(b, e);
      const [mx, my, mz] = edgeMid, [hx, hy, hz] = edgeHalf, h2 = hx * hx + hy * hy + hz * hz;
      const t = rimToSegment(a, end, mx, my, mz, hx, hy, hz, clamp(((cx - mx) * hx + (cy - my) * hy + (cz - mz) * hz) / h2));
      if (Number.isNaN(t)) continue;
      p.set(rimP);
      q[0] = mx + t * hx; q[1] = my + t * hy; q[2] = mz + t * hz;
      let x = hy * rimT[2] - hz * rimT[1], y = hz * rimT[0] - hx * rimT[2], z = hx * rimT[1] - hy * rimT[0];
      if (Math.abs(t) === 1 || x * x + y * y + z * z < 1e-3 * h2) { x = q[0] - p[0]; y = q[1] - p[1]; z = q[2] - p[2]; }
      offerAtRim(a, b, end, handicap, x, y, z);
    }
  }
}

/** Offers a direction at the last point of a rim of a, turned outwards, if it lies between those of the cap and the side. */
function offerAtRim(a: View, b: View, end: number, handicap: number, x: number, y: number, z: number): void {
  const out = x * rimW[0] + y * rimW[1] + z * rimW[2], up = end * (x * a.a0 + y * a.a1 + z * a.a2);
  if (out * up < 0) return;
  const k = out + up < 0 ? -1 : 1;
  offerPoint(a, b, handicap, k * x, k * y, k * z, RIM);
}

function cylinderPoly(a: View, b: View, tolerance: number): void {
  const hair = 1e-4 * Math.min(a.size, b.size);
  facesOfB(a, b, 0);
  for (let end = -1; end <= 1 && !apart; end += 2) {
    const x = end * a.a0, y = end * a.a1, z = end * a.a2;
    if (offer(separation(a, b, x, y, z), 0.5 * tolerance, x, y, z, FACE)) { best.owner = 0; best.i = end; }
  }
  if (apart) return;
  sideAgainstEdges(a, b, tolerance);
  // Corners, and with them the edges that run along the cylinder.
  for (let i = 0; i < b.hull.vertices.length && !apart; i++) {
    for (let k = 0; k < 3; k++) q[k] = b.v[3 * i + k];
    let x = q[0] - a.c0, y = q[1] - a.c1, z = q[2] - a.c2;
    const t = x * a.a0 + y * a.a1 + z * a.a2, l = Math.hypot(x - t * a.a0, y - t * a.a1, z - t * a.a2);
    if (!(l > 1e-9)) continue;
    x = (x - t * a.a0) / l; y = (y - t * a.a1) / l; z = (z - t * a.a2) / l;
    const s = Math.max(-a.h, Math.min(a.h, t));
    p[0] = a.c0 + s * a.a0 + a.r * x; p[1] = a.c1 + s * a.a1 + a.r * y; p[2] = a.c2 + s * a.a2 + a.r * z;
    offerPoint(a, b, hair, x, y, z);
  }
  if (!apart) rimsAgainstEdges(a, b, tolerance);
}

/** Rims of a against the side of b; `turn` = -1 if a is the second shape. */
function rimsAgainstSide(a: View, b: View, first: View, second: View, turn: number, handicap: number): void {
  for (let end = -1; end <= 1 && !apart; end += 2) {
    const cx = a.c0 + end * a.h * a.a0, cy = a.c1 + end * a.h * a.a1, cz = a.c2 + end * a.h * a.a2;
    const hx = b.h * b.a0, hy = b.h * b.a1, hz = b.h * b.a2;
    const t = rimToSegment(a, end, b.c0, b.c1, b.c2, hx, hy, hz, clamp(((cx - b.c0) * b.a0 + (cy - b.c1) * b.a1 + (cz - b.c2) * b.a2) / b.h));
    if (Number.isNaN(t)) continue;
    // Across the axis of b, from the rim to it.
    let x = b.c0 - rimP[0], y = b.c1 - rimP[1], z = b.c2 - rimP[2];
    const s = x * b.a0 + y * b.a1 + z * b.a2, along = Math.max(-b.h, Math.min(b.h, -s));
    x -= s * b.a0; y -= s * b.a1; z -= s * b.a2;
    const l = Math.hypot(x, y, z);
    if (!(l > 1e-9)) continue;
    const mine = turn > 0 ? p : q, other = turn > 0 ? q : p;
    mine.set(rimP);
    other[0] = b.c0 + along * b.a0 - (b.r * x) / l; other[1] = b.c1 + along * b.a1 - (b.r * y) / l; other[2] = b.c2 + along * b.a2 - (b.r * z) / l;
    offerPoint(first, second, handicap, turn * x, turn * y, turn * z, RIM);
  }
}

const start = new Float64Array(3);
function rimsAgainstRims(a: View, b: View, handicap: number): void {
  for (let i = -1; i <= 1; i += 2) {
    for (let j = -1; j <= 1; j += 2) {
      const cx = b.c0 + j * b.h * b.a0, cy = b.c1 + j * b.h * b.a1, cz = b.c2 + j * b.h * b.a2;
      // Two rims can be close in two places, one on either side of the line between the centres.
      for (let side = -1; side <= 1; side += 2) {
        if (!onRim(a, i, cx, cy, cz)) { rimW[0] = a.e[0]; rimW[1] = a.e[1]; rimW[2] = a.e[2]; rimT[0] = a.e[3]; rimT[1] = a.e[4]; rimT[2] = a.e[5]; }
        for (let k = 0; k < 3; k++) start[k] = (k === 0 ? a.c0 + i * a.h * a.a0 : k === 1 ? a.c1 + i * a.h * a.a1 : a.c2 + i * a.h * a.a2) + a.r * (rimW[k] + side * rimT[k]);
        let good = true, tx = 0, ty = 0, tz = 0;
        for (let round = 0; round < 2 * ROUNDS && good; round++) {
          good = onRim(b, j, start[0], start[1], start[2]);
          if (!good) break;
          q.set(rimP);
          tx = rimT[0]; ty = rimT[1]; tz = rimT[2];
          good = onRim(a, i, q[0], q[1], q[2]);
          if (!good) break;
          p.set(rimP);
          // Where the two tangents come closest.
          const c = tx * rimT[0] + ty * rimT[1] + tz * rimT[2], dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
          const u = dx * rimT[0] + dy * rimT[1] + dz * rimT[2], w = dx * tx + dy * ty + dz * tz, det = 1 - c * c;
          const step = det > 1e-3 ? Math.max(-a.r, Math.min(a.r, (u - c * w) / det)) : 0;
          for (let k = 0; k < 3; k++) start[k] = p[k] + step * rimT[k];
        }
        if (!good) continue;
        let x = ty * rimT[2] - tz * rimT[1], y = tz * rimT[0] - tx * rimT[2], z = tx * rimT[1] - ty * rimT[0];
        if (x * x + y * y + z * z < 1e-3) { x = q[0] - p[0]; y = q[1] - p[1]; z = q[2] - p[2]; }
        offerAtRim(a, b, i, handicap, x, y, z);
        if (apart) return;
      }
    }
  }
}

function cylinderCylinder(a: View, b: View, tolerance: number): void {
  const hair = 1e-4 * Math.min(a.size, b.size);
  for (let end = -1; end <= 1; end += 2) {
    if (offer(separation(a, b, end * a.a0, end * a.a1, end * a.a2), 0, end * a.a0, end * a.a1, end * a.a2, FACE)) { best.owner = 0; best.i = end; }
    if (offer(separation(a, b, end * b.a0, end * b.a1, end * b.a2), 0.5 * tolerance, end * b.a0, end * b.a1, end * b.a2, FACE)) { best.owner = 1; best.i = -end; }
  }
  if (apart) return;
  sides(a, b, hair);
  if (apart) return;
  rimsAgainstSide(a, b, a, b, 1, tolerance);
  if (!apart) rimsAgainstSide(b, a, a, b, -1, tolerance);
  if (!apart) rimsAgainstRims(a, b, tolerance);
}

/** Two axes with something round about them: along the shortest way between the segments, and across both. */
function sides(a: View, b: View, handicap: number): void {
  const dx = b.c0 - a.c0, dy = b.c1 - a.c1, dz = b.c2 - a.c2;
  closest(-dx, -dy, -dz, a.h * a.a0, a.h * a.a1, a.h * a.a2, b.h * b.a0, b.h * b.a1, b.h * b.a2);
  const s = st[0] * a.h, t = st[1] * b.h;
  const touch = (x: number, y: number, z: number): void => {
    const l = Math.hypot(x, y, z);
    if (!(l > 1e-9)) return;
    p[0] = a.c0 + s * a.a0 + (a.r * x) / l; p[1] = a.c1 + s * a.a1 + (a.r * y) / l; p[2] = a.c2 + s * a.a2 + (a.r * z) / l;
    q[0] = b.c0 + t * b.a0 - (b.r * x) / l; q[1] = b.c1 + t * b.a1 - (b.r * y) / l; q[2] = b.c2 + t * b.a2 - (b.r * z) / l;
    offerPoint(a, b, handicap, x, y, z);
  };
  const x = a.a1 * b.a2 - a.a2 * b.a1, y = a.a2 * b.a0 - a.a0 * b.a2, z = a.a0 * b.a1 - a.a1 * b.a0;
  if (a.h > 0 && b.h > 0 && x * x + y * y + z * z > 1e-6) {
    const k = x * dx + y * dy + z * dz < 0 ? -1 : 1;
    touch(k * x, k * y, k * z);
  }
  const wx = dx + t * b.a0 - s * a.a0, wy = dy + t * b.a1 - s * a.a1, wz = dz + t * b.a2 - s * a.a2;
  for (const c of [a, b]) {
    if (!c.flat) continue;
    const u = wx * c.a0 + wy * c.a1 + wz * c.a2;
    touch(wx - u * c.a0, wy - u * c.a1, wz - u * c.a2);
  }
}

function roundPoly(a: View, b: View, tolerance: number): void {
  const lies = a.h > 0 ? tolerance : 0;
  facesOfB(a, b, 0);
  if (apart) return;
  if (a.h > 0) sideAgainstEdges(a, b, lies);
  const hx = a.h * a.a0, hy = a.h * a.a1, hz = a.h * a.a2, { r } = a;
  // Edges, and corners as their ends.
  for (let e = 0; e < b.hull.edges.length && !apart; e++) {
    readEdge(b, e);
    const [mx, my, mz] = edgeMid, [ex, ey, ez] = edgeHalf;
    closest(a.c0 - mx, a.c1 - my, a.c2 - mz, hx, hy, hz, ex, ey, ez);
    const s = st[0], t = st[1];
    q[0] = mx + t * ex; q[1] = my + t * ey; q[2] = mz + t * ez;
    const x = q[0] - a.c0 - s * hx, y = q[1] - a.c1 - s * hy, z = q[2] - a.c2 - s * hz, l = Math.hypot(x, y, z);
    if (!(l > 1e-9)) continue;
    p[0] = a.c0 + s * hx + (r * x) / l; p[1] = a.c1 + s * hy + (r * y) / l; p[2] = a.c2 + s * hz + (r * z) / l;
    offerPoint(a, b, 0, x, y, z);
  }
}

function roundCylinder(a: View, b: View): void {
  for (let end = -1; end <= 1; end += 2) {
    if (offer(separation(a, b, end * b.a0, end * b.a1, end * b.a2), 0, end * b.a0, end * b.a1, end * b.a2, FACE)) { best.owner = 1; best.i = -end; }
  }
  if (apart) return;
  // The core of a capsule may lie deep in the cylinder, for a ball the next step finds everything.
  if (a.h > 0) {
    sides(a, b, 0);
    for (let end = -1; end <= 1 && !apart; end += 2) {
      const s = rimToSegment(b, end, a.c0, a.c1, a.c2, a.h * a.a0, a.h * a.a1, a.h * a.a2, 0);
      if (!Number.isNaN(s)) offerCore(a, b, s * a.h, rimP[0], rimP[1], rimP[2]);
    }
  }
  if (apart) return;
  // The distance to a convex shape along a line has one minimum, which lies where the way to the closest point is across the line.
  let lo = -a.h, hi = a.h, s = 0;
  for (let round = 0; round < BISECTIONS; round++) {
    s = 0.5 * (lo + hi);
    nearestOn(b, a.c0 + s * a.a0, a.c1 + s * a.a1, a.c2 + s * a.a2);
    const slope = (near[0] - a.c0 - s * a.a0) * a.a0 + (near[1] - a.c1 - s * a.a1) * a.a1 + (near[2] - a.c2 - s * a.a2) * a.a2;
    if (lo === hi) break;
    if (slope > 0) lo = s; else hi = s;
  }
  offerCore(a, b, s, near[0], near[1], near[2]);
}

const near = new Float64Array(3);
/** The point of a cylinder closest to one outside of it. */
function nearestOn(b: View, x: number, y: number, z: number): void {
  x -= b.c0; y -= b.c1; z -= b.c2;
  const t = x * b.a0 + y * b.a1 + z * b.a2, u = Math.max(-b.h, Math.min(b.h, t));
  x -= t * b.a0; y -= t * b.a1; z -= t * b.a2;
  const k = Math.min(1, b.r / Math.max(1e-30, Math.hypot(x, y, z)));
  near[0] = b.c0 + u * b.a0 + k * x; near[1] = b.c1 + u * b.a1 + k * y; near[2] = b.c2 + u * b.a2 + k * z;
}

/** The direction from the core of a at s towards a point of b. */
function offerCore(a: View, b: View, s: number, x: number, y: number, z: number): void {
  const kx = a.c0 + s * a.a0, ky = a.c1 + s * a.a1, kz = a.c2 + s * a.a2, dx = x - kx, dy = y - ky, dz = z - kz, l = Math.hypot(dx, dy, dz);
  if (!(l > 1e-9)) return;
  q[0] = x; q[1] = y; q[2] = z;
  p[0] = kx + (a.r * dx) / l; p[1] = ky + (a.r * dy) / l; p[2] = kz + (a.r * dz) / l;
  offerPoint(a, b, 0, dx, dy, dz);
}

// ---------------------------------------------------------------------------------------------------------------------
// Points

/** Candidates: the point on the first shape, how deep it is, and its name. */
const MOST = 100;
const cand = new Float64Array(3 * MOST), candDepth = new Float64Array(MOST), candFeature = new Uint32Array(MOST);
let count = 0;
const chosen = new Int32Array(MAX_CONTACTS);

function put(x: number, y: number, z: number, depth: number, feature: number): void {
  if (depth < -gap || count === MOST) return;
  cand[3 * count] = x; cand[3 * count + 1] = y; cand[3 * count + 2] = z;
  candDepth[count] = depth;
  candFeature[count++] = feature;
}

/** The deepest, the one furthest from it, and those that add most area on either side. Whoever comes first keeps a small advantage. */
function reduce(nx: number, ny: number, nz: number): number {
  if (count <= MAX_CONTACTS) {
    for (let i = 0; i < count; i++) chosen[i] = i;
    return count;
  }
  let first = 0, second = 0, far = 0, extent = 0;
  for (let i = 1; i < count; i++) extent = Math.max(extent, Math.abs(cand[3 * i] - cand[0]), Math.abs(cand[3 * i + 1] - cand[1]), Math.abs(cand[3 * i + 2] - cand[2]));
  for (let i = 1; i < count; i++) if (candDepth[i] > candDepth[first] + 1e-3 * extent) first = i;
  const fx = cand[3 * first], fy = cand[3 * first + 1], fz = cand[3 * first + 2];
  for (let i = 0; i < count; i++) {
    const d = (cand[3 * i] - fx) ** 2 + (cand[3 * i + 1] - fy) ** 2 + (cand[3 * i + 2] - fz) ** 2;
    if (d > far * 1.02) { far = d; second = i; }
  }
  const ex = cand[3 * second] - fx, ey = cand[3 * second + 1] - fy, ez = cand[3 * second + 2] - fz;
  const sx = ny * ez - nz * ey, sy = nz * ex - nx * ez, sz = nx * ey - ny * ex;
  let left = -1, right = -1, hi = 1e-3 * far, lo = -1e-3 * far;
  for (let i = 0; i < count; i++) {
    if (i === first || i === second) continue;
    const s = sx * (cand[3 * i] - fx) + sy * (cand[3 * i + 1] - fy) + sz * (cand[3 * i + 2] - fz);
    if (s > hi * 1.02) { hi = s; left = i; } else if (s < lo * 1.02) { lo = s; right = i; }
  }
  let n = 0;
  chosen[n++] = first;
  if (second !== first) chosen[n++] = second;
  if (left >= 0) chosen[n++] = left;
  if (right >= 0) chosen[n++] = right;
  return n;
}

/** A plane as the end of a shape: normal (outwards) and offset. How far along (nx, ny, nz) it lies over a point. */
interface Plane { x: number; y: number; z: number; d: number }
const over = (m: Plane, nx: number, ny: number, nz: number, x: number, y: number, z: number): number =>
  (m.d - m.x * x - m.y * y - m.z * z) / (m.x * nx + m.y * ny + m.z * nz);

/** The face of b that looks against the normal most directly. */
function opposed(b: View, nx: number, ny: number, nz: number): number {
  let face = 0, least = Infinity;
  for (let f = 0; f < b.hull.faces.length; f++) {
    const c = b.n[3 * f] * nx + b.n[3 * f + 1] * ny + b.n[3 * f + 2] * nz;
    if (c < least - 1e-6) { least = c; face = f; }
  }
  return face;
}
const planeOf = (b: View, f: number): Plane => ({ x: b.n[3 * f], y: b.n[3 * f + 1], z: b.n[3 * f + 2], d: b.d[f] });
const capOf = (a: View, end: number): Plane => {
  const x = end * a.a0, y = end * a.a1, z = end * a.a2;
  return { x, y, z, d: x * a.c0 + y * a.c1 + z * a.c2 + a.h };
};

/**
 * Outward normals of the sides of a face seen along n, as (x, y, z, offset) per edge. `sign` is 1 if the face looks along n, -1 if against it.
 */
const wall = new Float64Array(4 * 32);
let walls = 0;
function wallsOf(b: View, f: number, sign: number, nx: number, ny: number, nz: number): void {
  const { loop } = b.hull.faces[f];
  walls = loop.length;
  for (let k = 0; k < walls; k++) {
    const i = 3 * loop[k], j = 3 * loop[(k + 1) % walls];
    const x = b.v[j] - b.v[i], y = b.v[j + 1] - b.v[i + 1], z = b.v[j + 2] - b.v[i + 2];
    let wx = sign * (y * nz - z * ny), wy = sign * (z * nx - x * nz), wz = sign * (x * ny - y * nx);
    const l = 1 / Math.max(1e-30, Math.hypot(wx, wy, wz));
    wx *= l; wy *= l; wz *= l;
    wall[4 * k] = wx; wall[4 * k + 1] = wy; wall[4 * k + 2] = wz;
    wall[4 * k + 3] = wx * b.v[i] + wy * b.v[i + 1] + wz * b.v[i + 2];
  }
}
/** Whether a point lies between the walls, moved out by `slack`. */
function within(x: number, y: number, z: number, slack: number): boolean {
  for (let k = 0; k < walls; k++) if (wall[4 * k] * x + wall[4 * k + 1] * y + wall[4 * k + 2] * z > wall[4 * k + 3] + slack) return false;
  return true;
}
/** The part of a segment from (x, y, z) along d, 0 to 1, between the walls moved out by `slack`, and the walls that end it (-1 for none). */
const cut = { from: 0, to: 1, enter: -1, leave: -1 };
function clip(x: number, y: number, z: number, dx: number, dy: number, dz: number, slack: number): boolean {
  cut.from = 0; cut.to = 1; cut.enter = -1; cut.leave = -1;
  for (let k = 0; k < walls; k++) {
    const room = wall[4 * k + 3] + slack - wall[4 * k] * x - wall[4 * k + 1] * y - wall[4 * k + 2] * z;
    const way = wall[4 * k] * dx + wall[4 * k + 1] * dy + wall[4 * k + 2] * dz;
    if (Math.abs(way) < 1e-12) { if (room < 0) return false; continue; }
    const t = room / way;
    if (way < 0) { if (t > cut.from) { cut.from = t; cut.enter = k; } } else if (t < cut.to) { cut.to = t; cut.leave = k; }
  }
  return cut.from <= cut.to;
}

/** Contacts of a face of `ref` with the most opposed face of `inc`. Depths and points are measured along the normal n of the first shape. */
function faceFace(ref: View, f: number, inc: View, refIsB: boolean, nx: number, ny: number, nz: number): void {
  // m points out of the reference face.
  const s = refIsB ? -1 : 1, mx = s * nx, my = s * ny, mz = s * nz;
  const g = opposed(inc, mx, my, mz), { loop } = inc.hull.faces[g], n = loop.length, slack = 2e-4 * Math.min(ref.size, inc.size);
  const plane = planeOf(inc, g), base = ((refIsB ? 1 : 0) << 25) | (f << 19) | (g << 13);
  const add = (x: number, y: number, z: number, height: number, feature: number): void => {
    // Kept is the point on the first shape.
    if (refIsB) put(x, y, z, -height, base | feature);
    else put(x - height * mx, y - height * my, z - height * mz, -height, base | feature);
  };
  wallsOf(ref, f, 1, mx, my, mz);
  for (let k = 0; k < n; k++) {
    const i = 3 * loop[k], j = 3 * loop[(k + 1) % n], x = inc.v[i], y = inc.v[i + 1], z = inc.v[i + 2];
    const dx = inc.v[j] - x, dy = inc.v[j + 1] - y, dz = inc.v[j + 2] - z;
    if (!clip(x, y, z, dx, dy, dz, slack)) continue;
    const h = mx * x + my * y + mz * z - ref.d[f], dh = mx * dx + my * dy + mz * dz, { from, to, enter, leave } = cut;
    add(x + from * dx, y + from * dy, z + from * dz, h + from * dh, from === 0 ? k : 2048 | (k << 6) | (enter << 1));
    if (to < 1 && to > from) add(x + to * dx, y + to * dy, z + to * dz, h + to * dh, 2048 | (k << 6) | (leave << 1) | 1);
  }
  // Corners of the reference face over the other one.
  if (plane.x * mx + plane.y * my + plane.z * mz > -0.05) return;
  const corners = ref.hull.faces[f].loop;
  wallsOf(inc, g, -1, mx, my, mz);
  for (let k = 0; k < corners.length; k++) {
    const i = 3 * corners[k], x = ref.v[i], y = ref.v[i + 1], z = ref.v[i + 2];
    if (!within(x, y, z, -slack)) continue;
    const height = over(plane, mx, my, mz, x, y, z);
    add(x + height * mx, y + height * my, z + height * mz, height, 64 | k);
  }
}

/**
 * Four points on the rim of a cap: fixed ones a quarter turn apart, so that a coin at rest keeps its contacts, but for a cap that is tilted
 * towards `other` the lowest point of all instead of the nearest of them. Without that a coin would wobble like a square. The points are
 * in `cap` afterwards: position and depth. `sign`: 1 if the cap belongs to the first shape and looks along n, else -1.
 */
const cap = new Float64Array(16);
const capName = new Uint32Array(4);
function capPoints(a: View, end: number, other: Plane, sign: number, nx: number, ny: number, nz: number): void {
  const { e, r } = a, cx = a.c0 + end * a.h * a.a0, cy = a.c1 + end * a.h * a.a1, cz = a.c2 + end * a.h * a.a2;
  const depthAt = (x: number, y: number, z: number): number => -sign * over(other, nx, ny, nz, x, y, z);
  const middle = depthAt(cx, cy, cz);
  const u = depthAt(cx + r * e[0], cy + r * e[1], cz + r * e[2]) - middle, w = depthAt(cx + r * e[3], cy + r * e[4], cz + r * e[5]) - middle;
  const tilt = Math.hypot(u, w), base = end > 0 ? 8 : 0;
  const nearest = tilt < FLAT ? -1 : Math.abs(u) >= Math.abs(w) ? (u > 0 ? 0 : 2) : w > 0 ? 1 : 3;
  for (let k = 0; k < 4; k++) {
    const c = k === nearest ? u / tilt : k === 0 ? 1 : k === 2 ? -1 : 0, s = k === nearest ? w / tilt : k === 1 ? 1 : k === 3 ? -1 : 0;
    cap[4 * k] = cx + r * (c * e[0] + s * e[3]);
    cap[4 * k + 1] = cy + r * (c * e[1] + s * e[4]);
    cap[4 * k + 2] = cz + r * (c * e[2] + s * e[5]);
    cap[4 * k + 3] = middle + c * u + s * w;
    capName[k] = base + (k === nearest ? 4 : k);
  }
}

/** The part of a segment, 0 to 1, over a cap when seen along n. Leaves it in `cut`. */
function clipByCap(b: View, end: number, x: number, y: number, z: number, dx: number, dy: number, dz: number, nx: number, ny: number, nz: number): boolean {
  const plane = capOf(b, end), cx = b.c0 + end * b.h * b.a0, cy = b.c1 + end * b.h * b.a1, cz = b.c2 + end * b.h * b.a2;
  // Both ends moved along n into the plane of the cap.
  const h = over(plane, nx, ny, nz, x, y, z), g = over(plane, nx, ny, nz, x + dx, y + dy, z + dz) - h;
  const px = x + h * nx - cx, py = y + h * ny - cy, pz = z + h * nz - cz, qx = dx + g * nx, qy = dy + g * ny, qz = dz + g * nz;
  const a = qx * qx + qy * qy + qz * qz, r = b.r * 1.001;
  if (a < 1e-20) { cut.from = 0; cut.to = 1; return px * px + py * py + pz * pz <= r * r; }
  const mid = -(px * qx + py * qy + pz * qz) / a, fx = px + mid * qx, fy = py + mid * qy, fz = pz + mid * qz, left = r * r - fx * fx - fy * fy - fz * fz;
  if (left < 0) return false;
  const half = Math.sqrt(left / a);
  cut.from = Math.max(0, mid - half);
  cut.to = Math.min(1, mid + half);
  return cut.from <= cut.to;
}

const overCap = (b: View, end: number, x: number, y: number, z: number, nx: number, ny: number, nz: number): boolean => clipByCap(b, end, x, y, z, 0, 0, 0, nx, ny, nz);

/** A cap of a, the first shape, on the face of b that looks against it. */
function capFace(a: View, end: number, b: View, nx: number, ny: number, nz: number): void {
  const f = opposed(b, nx, ny, nz), plane = planeOf(b, f), slack = 2e-4 * Math.min(a.size, b.size);
  if (plane.x * nx + plane.y * ny + plane.z * nz > -0.05) return;
  wallsOf(b, f, -1, nx, ny, nz);
  capPoints(a, end, plane, 1, nx, ny, nz);
  for (let k = 0; k < 4; k++) if (within(cap[4 * k], cap[4 * k + 1], cap[4 * k + 2], slack)) put(cap[4 * k], cap[4 * k + 1], cap[4 * k + 2], cap[4 * k + 3], capName[k]);
  if (count === 4) return;
  const { loop } = b.hull.faces[f], own = capOf(a, end);
  for (let k = 0; k < loop.length; k++) {
    const i = 3 * loop[k], j = 3 * loop[(k + 1) % loop.length], x = b.v[i], y = b.v[i + 1], z = b.v[i + 2], dx = b.v[j] - x, dy = b.v[j + 1] - y, dz = b.v[j + 2] - z;
    if (!clipByCap(a, end, x, y, z, dx, dy, dz, nx, ny, nz)) continue;
    const { from, to } = cut;
    const at = (t: number, name: number): void => {
      const px = x + t * dx, py = y + t * dy, pz = z + t * dz, depth = over(own, nx, ny, nz, px, py, pz);
      put(px + depth * nx, py + depth * ny, pz + depth * nz, depth, name);
    };
    at(from, from === 0 ? 64 | k : 128 | (k << 1));
    if (to < 1 && to > from) at(to, 129 | (k << 1));
  }
}

function capCap(a: View, i: number, b: View, j: number, nx: number, ny: number, nz: number): void {
  const onA = capOf(a, i), onB = capOf(b, j);
  capPoints(a, i, onB, 1, nx, ny, nz);
  for (let k = 0; k < 4; k++) if (overCap(b, j, cap[4 * k], cap[4 * k + 1], cap[4 * k + 2], nx, ny, nz)) put(cap[4 * k], cap[4 * k + 1], cap[4 * k + 2], cap[4 * k + 3], capName[k]);
  if (count === 4) return;
  const before = count;
  capPoints(b, j, onA, -1, nx, ny, nz);
  let all = true;
  for (let k = 0; k < 4; k++) {
    if (!overCap(a, i, cap[4 * k], cap[4 * k + 1], cap[4 * k + 2], nx, ny, nz)) { all = false; continue; }
    const depth = cap[4 * k + 3];
    put(cap[4 * k] + depth * nx, cap[4 * k + 1] + depth * ny, cap[4 * k + 2] + depth * nz, depth, 32 | capName[k]);
  }
  if (all && count - before === 4) {
    // The smaller cap is held by its own four points alone.
    for (let k = 0; k < 4; k++) {
      for (let c = 0; c < 3; c++) cand[3 * k + c] = cand[3 * (before + k) + c];
      candDepth[k] = candDepth[before + k];
      candFeature[k] = candFeature[before + k];
    }
    count = 4;
    return;
  }
  // Where the rims cross, in the plane of the cap of a.
  let dx = b.c0 + j * b.h * b.a0 - a.c0 - i * a.h * a.a0, dy = b.c1 + j * b.h * b.a1 - a.c1 - i * a.h * a.a1, dz = b.c2 + j * b.h * b.a2 - a.c2 - i * a.h * a.a2;
  const t = dx * a.a0 + dy * a.a1 + dz * a.a2;
  dx -= t * a.a0; dy -= t * a.a1; dz -= t * a.a2;
  const l = Math.hypot(dx, dy, dz), m = (l * l + a.r * a.r - b.r * b.r) / (2 * l), w2 = a.r * a.r - m * m;
  if (!(l > 1e-9) || w2 < 0) return;
  dx /= l; dy /= l; dz /= l;
  const w = Math.sqrt(w2), sx = a.a1 * dz - a.a2 * dy, sy = a.a2 * dx - a.a0 * dz, sz = a.a0 * dy - a.a1 * dx;
  for (let side = -1; side <= 1; side += 2) {
    const x = a.c0 + i * a.h * a.a0 + m * dx + side * w * sx, y = a.c1 + i * a.h * a.a1 + m * dy + side * w * sy, z = a.c2 + i * a.h * a.a2 + m * dz + side * w * sz;
    // Of caps that are tilted against each other this is only roughly true.
    if (overCap(b, j, x, y, z, nx, ny, nz)) put(x, y, z, -over(onB, nx, ny, nz, x, y, z), side < 0 ? 64 : 65);
  }
}

/** Names of the two ends of a line contact. They are those of the lowest points of the two caps, so a tilting barrel keeps them. */
const LOW = 4, HIGH = 12;

/**
 * Something long lies along something: the side of a cylinder or a capsule, on whichever shape it is, on a face, a cap, an edge or another side.
 * `long` is the one that lies, `sign` is 1 if it is the first shape. Leaves count at 0 if they touch in a point only.
 */
function lineOn(long: View, other: View, sign: number, nx: number, ny: number, nz: number): void {
  const mx = sign * nx, my = sign * ny, mz = sign * nz, { a0, a1, a2, h } = long, t = mx * a0 + my * a1 + mz * a2;
  // The line on the surface of the long one that is furthest along m.
  let ux = mx, uy = my, uz = mz;
  if (long.flat) {
    const l = 1 / Math.sqrt(Math.max(1e-12, 1 - t * t));
    ux = (mx - t * a0) * l; uy = (my - t * a1) * l; uz = (mz - t * a2) * l;
  }
  const x = long.c0 + long.r * ux - h * a0, y = long.c1 + long.r * uy - h * a1, z = long.c2 + long.r * uz - h * a2, dx = 2 * h * a0, dy = 2 * h * a1, dz = 2 * h * a2;
  /** (px, py, pz) on the long one, and how far the other surface is from there along m. */
  const add = (s: number, height: number, name: number): void => {
    const px = x + s * dx, py = y + s * dy, pz = z + s * dz;
    if (sign > 0) put(px, py, pz, -height, name);
    else put(px + height * mx, py + height * my, pz + height * mz, -height, name);
  };
  const onPlane = (plane: Plane): void => {
    if (cut.to - cut.from < 0.02) return;
    const { from, to } = cut;
    for (const s of [from, to]) add(s, over(plane, mx, my, mz, x + s * dx, y + s * dy, z + s * dz), s === from ? LOW : HIGH);
  };
  if (other.poly) {
    const f = opposed(other, mx, my, mz), plane = planeOf(other, f);
    if (plane.x * mx + plane.y * my + plane.z * mz < -0.9995) {
      wallsOf(other, f, -1, mx, my, mz);
      if (clip(x, y, z, dx, dy, dz, 2e-4 * Math.min(long.size, other.size))) onPlane(plane);
      if (count > 0) return;
    }
    // Along an edge? It has to be in front, and parallel.
    let front = -1, height = Infinity;
    for (let e = 0; e < other.hull.edges.length; e++) {
      readEdge(other, e);
      const l2 = edgeHalf[0] ** 2 + edgeHalf[1] ** 2 + edgeHalf[2] ** 2, c = edgeHalf[0] * a0 + edgeHalf[1] * a1 + edgeHalf[2] * a2;
      if (l2 - c * c > ALONG * l2) continue;
      const g = edgeMid[0] * mx + edgeMid[1] * my + edgeMid[2] * mz;
      if (g < height) { height = g; front = e; }
    }
    if (front < 0 || height > -other.reach(-mx, -my, -mz) + 0.1 * long.r) return;
    readEdge(other, front);
    alongside(edgeMid[0], edgeMid[1], edgeMid[2], edgeHalf[0], edgeHalf[1], edgeHalf[2], add, x, y, z, dx, dy, dz, mx, my, mz);
    return;
  }
  const c = mx * other.a0 + my * other.a1 + mz * other.a2;
  if (other.flat && c * c > 0.5) {
    const end = c > 0 ? -1 : 1;
    if (clipByCap(other, end, x, y, z, dx, dy, dz, mx, my, mz)) onPlane(capOf(other, end));
    return;
  }
  const together = a0 * other.a0 + a1 * other.a1 + a2 * other.a2;
  if (other.h === 0 || 1 - together * together > ALONG) return;
  const l = other.flat ? 1 / Math.sqrt(Math.max(1e-12, 1 - c * c)) : 1, k = other.flat ? c : 0, o = other;
  alongside(
    o.c0 - o.r * l * (mx - k * o.a0), o.c1 - o.r * l * (my - k * o.a1), o.c2 - o.r * l * (mz - k * o.a2), o.h * o.a0, o.h * o.a1, o.h * o.a2,
    add, x, y, z, dx, dy, dz, mx, my, mz,
  );
}

/** Two contacts at the ends of what a line x + s d, 0 to 1, has in common with a nearly parallel segment m + t h. */
function alongside(
  cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, add: (s: number, height: number, name: number) => void,
  x: number, y: number, z: number, dx: number, dy: number, dz: number, mx: number, my: number, mz: number,
): void {
  const d2 = dx * dx + dy * dy + dz * dz, mid = ((cx - x) * dx + (cy - y) * dy + (cz - z) * dz) / d2, wide = (hx * dx + hy * dy + hz * dz) / d2;
  const from = Math.max(0, mid - Math.abs(wide)), to = Math.min(1, mid + Math.abs(wide));
  if (to - from < 0.02) return;
  for (const s of [from, to]) {
    const t = clamp((s - mid) / wide);
    add(s, (cx + t * hx - x - s * dx) * mx + (cy + t * hy - y - s * dy) * my + (cz + t * hz - z - s * dz) * mz, s === from ? LOW : HIGH);
  }
}

/** Contacts of a solid with the half space under a plane through (px, py, pz) with the upward normal (ux, uy, uz). */
function onGround(a: View, ux: number, uy: number, uz: number, px: number, py: number, pz: number): void {
  const nx = -ux, ny = -uy, nz = -uz, ground: Plane = { x: ux, y: uy, z: uz, d: ux * px + uy * py + uz * pz };
  if (a.poly) {
    const n = a.hull.vertices.length, depthOf = (i: number): number => ground.d - ux * a.v[3 * i] - uy * a.v[3 * i + 1] - uz * a.v[3 * i + 2];
    let near = 0, deepest = 0;
    for (let i = 0; i < n; i++) {
      if (depthOf(i) >= -gap) near++;
      if (depthOf(i) > depthOf(deepest)) deepest = i;
    }
    // If there is a choice, the corners of the face that looks at the plane most directly, and the deepest. One on the far side would only take the place
    // of a corner that can touch.
    const face = near > MAX_CONTACTS ? a.hull.faces[opposed(a, ux, uy, uz)].loop : null;
    for (let i = 0; i < n; i++) if (!face || i === deepest || face.includes(i)) put(a.v[3 * i], a.v[3 * i + 1], a.v[3 * i + 2], depthOf(i), i);
    return;
  }
  const t = nx * a.a0 + ny * a.a1 + nz * a.a2, end = t >= 0 ? 1 : -1;
  capPoints(a, end, ground, 1, nx, ny, nz);
  for (let k = 0; k < 4; k++) put(cap[4 * k], cap[4 * k + 1], cap[4 * k + 2], cap[4 * k + 3], capName[k]);
  if (count === 4) return;
  // The other end of the line it lies on.
  const l = Math.sqrt(Math.max(0, 1 - t * t));
  if (l < 1e-3) return;
  const x = a.c0 - end * a.h * a.a0 + (a.r * (nx - t * a.a0)) / l, y = a.c1 - end * a.h * a.a1 + (a.r * (ny - t * a.a1)) / l, z = a.c2 - end * a.h * a.a2 + (a.r * (nz - t * a.a2)) / l;
  put(x, y, z, ground.d - ux * x - uy * y - uz * z, end > 0 ? LOW : HIGH);
}

// ---------------------------------------------------------------------------------------------------------------------

/** Order in which the shapes of a pair are taken: round, cylinder, polyhedron. */
const rank = (v: View): number => (v.poly ? 2 : v.flat ? 1 : 0);

function emit(a: Solid, nx: number, ny: number, nz: number, turned: boolean, out: ContactSet): number {
  out.setNormal(nx, ny, nz);
  const total = reduce(nx, ny, nz), [ox, oy, oz] = a.p;
  for (let i = 0; i < total; i++) {
    const c = chosen[i], d = candDepth[c], x = ox + cand[3 * c], y = oy + cand[3 * c + 1], z = oz + cand[3 * c + 2];
    out.add(x, y, z, x - d * nx, y - d * ny, z - d * nz, candFeature[c]);
  }
  if (turned) out.flip();
  return out.count;
}

export function collideConvex(a: Solid, b: Solid, margin: number, out: ContactSet): number {
  count = 0;
  gap = margin;
  apart = false;
  if (a.kind === SOLID_PLANE || b.kind === SOLID_PLANE) {
    const turned = a.kind === SOLID_PLANE, solid = turned ? b : a, plane = turned ? a : b, { R } = plane;
    if (solid.kind === SOLID_PLANE) return 0;
    viewA.place(solid, 0, 0, 0);
    const height = -(R[1] * (plane.p[0] - solid.p[0]) + R[4] * (plane.p[1] - solid.p[1]) + R[7] * (plane.p[2] - solid.p[2])) - viewA.reach(-R[1], -R[4], -R[7]);
    if (height > margin) return 0;
    out.gap = height;
    onGround(viewA, R[1], R[4], R[7], plane.p[0] - solid.p[0], plane.p[1] - solid.p[1], plane.p[2] - solid.p[2]);
    return emit(solid, -R[1], -R[4], -R[7], turned, out);
  }
  viewA.place(a, 0, 0, 0);
  viewB.place(b, b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]);
  const turned = rank(viewA) > rank(viewB), first = turned ? viewB : viewA, second = turned ? viewA : viewB;
  // Directions that are nearly as good as the best one are interchangeable, but a change of direction moves every point. Faces come first.
  const tolerance = 0.01 * Math.min(first.size, second.size, 0.2) + 2e-4;
  search(first, second, tolerance);
  if (apart || best.score === -Infinity) return 0;

  let { x, y, z, separation: s } = best;
  points(first, second, x, y, z);
  if (count === 0 && best.way !== FACE) put(best.p[0], best.p[1], best.p[2], -s, 256);
  else if (count === 0 && first.poly) {
    // In front of a face without anything over it: the corner beside it is further away than that.
    if (s < 0) deepestCorner(first, second, x, y, z);
  } else if (count === 0 && !first.flat) outermost(first, x, y, z, s);
  else if (count === 0) {
    // What touches is beside the face, in a direction that was only a little better or worse.
    const { owner } = best;
    noFaces = true;
    search(first, second, tolerance);
    noFaces = false;
    if (best.separation >= s - 2 * tolerance && best.score !== -Infinity) {
      ({ x, y, z, separation: s } = best);
      points(first, second, x, y, z);
      if (count === 0) put(best.p[0], best.p[1], best.p[2], -s, 256);
    } else {
      best.owner = owner;
      best.separation = s;
      if (owner === 0) deepestCorner(first, second, x, y, z);
      else outermost(first, x, y, z, s);
    }
  }
  out.gap = s;
  // `a` is where all positions are measured from, whichever of the two comes first.
  return emit(a, x, y, z, turned, out);
}

function search(first: View, second: View, tolerance: number): void {
  best.score = -Infinity;
  if (first.poly) polyPoly(first, second, tolerance);
  else if (first.flat) (second.poly ? cylinderPoly : cylinderCylinder)(first, second, tolerance);
  else if (second.poly) roundPoly(first, second, tolerance);
  else roundCylinder(first, second);
}

function points(a: View, b: View, x: number, y: number, z: number): void {
  if (best.way === RIM) return;
  if (a.poly) {
    if (best.way === FACE) {
      if (best.owner === 0) faceFace(a, best.i, b, false, x, y, z);
      else faceFace(b, best.i, a, true, x, y, z);
      return;
    }
    const { edges } = a.hull, i = edges[best.i], j = b.hull.edges[best.j], va = 3 * i.a, vb = 3 * j.a;
    const ax = 0.5 * (a.v[3 * i.b] - a.v[va]), ay = 0.5 * (a.v[3 * i.b + 1] - a.v[va + 1]), az = 0.5 * (a.v[3 * i.b + 2] - a.v[va + 2]);
    const bx = 0.5 * (b.v[3 * j.b] - b.v[vb]), by = 0.5 * (b.v[3 * j.b + 1] - b.v[vb + 1]), bz = 0.5 * (b.v[3 * j.b + 2] - b.v[vb + 2]);
    closest(a.v[va] + ax - b.v[vb] - bx, a.v[va + 1] + ay - b.v[vb + 1] - by, a.v[va + 2] + az - b.v[vb + 2] - bz, ax, ay, az, bx, by, bz);
    const t = st[0];
    put(a.v[va] + (1 + t) * ax, a.v[va + 1] + (1 + t) * ay, a.v[va + 2] + (1 + t) * az, -best.separation, (1 << 26) | (best.i << 7) | best.j);
    return;
  }
  const t = x * a.a0 + y * a.a1 + z * a.a2, c = b.poly ? 0 : x * b.a0 + y * b.a1 + z * b.a2;
  if (a.flat && t * t > 0.5) {
    const end = t > 0 ? 1 : -1;
    if (b.poly) capFace(a, end, b, x, y, z);
    else if (c * c > 0.5) capCap(a, end, b, c > 0 ? -1 : 1, x, y, z);
    else lineOn(b, a, -1, x, y, z);
    return;
  }
  if (a.h > 0 && (a.flat || t * t < 0.01)) lineOn(a, b, 1, x, y, z);
}

/** One contact at the deepest point of the shape that does not own the face. */
function deepestCorner(a: View, b: View, x: number, y: number, z: number): void {
  const own = best.owner === 0, v = own ? b : a, sign = own ? -1 : 1, s = best.separation;
  if (!v.poly) {
    // The cap of a cylinder on another cylinder: from that one's point back to the first shape.
    outermost(v, sign * x, sign * y, sign * z, s, own);
    return;
  }
  let most = -Infinity, at = 0;
  for (let i = 0; i < 3 * v.hull.vertices.length; i += 3) {
    const d = sign * (x * v.v[i] + y * v.v[i + 1] + z * v.v[i + 2]);
    if (d > most + 1e-9) { most = d; at = i; }
  }
  const k = own ? -s : 0;
  put(v.v[at] + k * x, v.v[at + 1] + k * y, v.v[at + 2] + k * z, -s, 256);
}

/** One contact at the point of a round shape that is furthest along (x, y, z). `back`: it is the second shape, and the point on the first is `s` beyond. */
function outermost(a: View, x: number, y: number, z: number, s: number, back = false): void {
  const t = x * a.a0 + y * a.a1 + z * a.a2, along = Math.abs(t) < 1e-6 ? 0 : (t > 0 ? 1 : -1) * a.h, l = a.flat ? Math.sqrt(Math.max(0, 1 - t * t)) : 1;
  const k = a.flat ? (l > 1e-6 ? a.r / l : 0) : a.r, u = a.flat ? t : 0, d = back ? s : 0;
  put(
    a.c0 + along * a.a0 + k * (x - u * a.a0) + d * x, a.c1 + along * a.a1 + k * (y - u * a.a1) + d * y,
    a.c2 + along * a.a2 + k * (z - u * a.a2) + d * z, -s, 256,
  );
}
