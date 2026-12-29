import type { ColliderDesc, SceneDesc } from '../scene/types.ts';
import { DYNAMIC, type Bodies } from './bodies.ts';
import { hullOf, hullRadius, hullReach } from '../math/hull.ts';
import { collide, ContactSet, MAX_CONTACTS, SOLID_BOX, SOLID_CAPSULE, SOLID_CYLINDER, SOLID_HULL, SOLID_PLANE, SOLID_SPHERE, type Solid } from './collide.ts';
import { realArray, type Precision, type RealArray } from './linalg.ts';

/** Offsets of one contact inside Manifold.c. Triples are ordered normal, tangent, bitangent. */
export const RA = 0; // lever arm on A at x^t, world axes
export const RB = 3;
export const C0 = 6; // C*(x^t): penetration beyond the slop, tangential slip carried over from earlier steps
export const LAMBDA = 9;
export const KN = 12;
export const KT = 13; // both friction rows share one stiffness, so friction does not depend on the choice of basis
export const ERR = 14; // C* at the latest dual update
export const STICK = 17; // 1 if static friction held at the end of the last step
export const CONTACT_STRIDE = 18;

export class Manifold {
  key = 0;
  bodyA = 0;
  bodyB = 0;
  colliderA = 0;
  colliderB = 0;
  muS = 0;
  muD = 0;
  /** S = effective mass / h^2. */
  massScale = 0;
  count = 0;
  /** Rows n, t, b. */
  readonly basis: RealArray;
  readonly c: RealArray;
  readonly feature = new Uint32Array(MAX_CONTACTS);

  constructor(precision: Precision) {
    this.basis = realArray(precision, 9);
    this.c = realArray(precision, CONTACT_STRIDE * MAX_CONTACTS);
  }
}

interface Collider extends Solid {
  body: number;
  desc: ColliderDesc;
  /** Radius about the shape's own centre. */
  bound: number;
}

function boundingRadius(c: ColliderDesc): number {
  switch (c.shape.type) {
    case 'box':
      return Math.hypot(...c.shape.half);
    case 'sphere':
      return c.shape.radius;
    case 'capsule':
      return c.shape.radius + c.shape.halfLength;
    case 'cylinder':
      return Math.hypot(c.shape.radius, c.shape.halfLength);
    case 'hull':
      return hullRadius(c.shape.points);
    case 'plane':
      return Infinity;
  }
}

const KIND = { box: SOLID_BOX, sphere: SOLID_SPHERE, capsule: SOLID_CAPSULE, plane: SOLID_PLANE, cylinder: SOLID_CYLINDER, hull: SOLID_HULL } as const;

/** Broadphase, narrowphase and contact persistence. Used by every CPU solver. */
export class ContactSystem {
  /** Live manifolds are manifolds[0 .. count). */
  manifolds: Manifold[] = [];
  count = 0;
  /** Pairs that passed the broadphase in the latest update. */
  pairCount = 0;

  private previous: Manifold[] = [];
  private previousCount = 0;
  private readonly lookup = new Map<number, number>();
  private readonly colliders: Collider[];
  /** Solid collider indices, kept sorted by the lower x bound. Nearly sorted from step to step. */
  private readonly sorted: Int32Array;
  private readonly planes: number[] = [];
  private readonly lo: Float64Array;
  private readonly hi: Float64Array;
  private readonly margin: Float64Array;
  private readonly excluded = new Set<number>();
  private readonly set = new ContactSet();
  private readonly bodies: Bodies;
  private readonly precision: Precision;

  constructor(scene: SceneDesc, bodies: Bodies, precision: Precision) {
    this.bodies = bodies;
    this.precision = precision;
    this.colliders = scene.colliders.map((desc) => {
      const s = desc.shape;
      return {
        desc,
        body: desc.body,
        bound: boundingRadius(desc),
        kind: KIND[s.type],
        p: new Float64Array(3),
        R: new Float64Array(9),
        half: s.type === 'box' ? Float64Array.from(s.half) : s.type === 'hull' ? Float64Array.from(hullReach(s.points)) : Float64Array.of(0, 'halfLength' in s ? s.halfLength : 0, 0),
        radius: 'radius' in s ? s.radius : 0,
        ...(s.type === 'hull' ? { hull: hullOf(s.points) } : {}),
      };
    });
    const solid: number[] = [];
    this.colliders.forEach((c, i) => {
      if (c.kind === SOLID_PLANE) {
        this.planes.push(i);
        return;
      }
      solid.push(i);
      bodies.reach[c.body] = Math.max(bodies.reach[c.body], Math.hypot(...c.desc.pos) + c.bound);
    });
    this.sorted = Int32Array.from(solid);
    this.lo = new Float64Array(3 * this.colliders.length);
    this.hi = new Float64Array(3 * this.colliders.length);
    this.margin = new Float64Array(bodies.count);
    for (const j of scene.joints) if (!j.collide) this.excluded.add(this.pairKey(Math.min(j.bodyA, j.bodyB), Math.max(j.bodyA, j.bodyB)));
  }

  /** Lets two formerly jointed bodies collide, once their joint has broken. */
  allowPair(a: number, b: number): void {
    this.excluded.delete(this.pairKey(Math.min(a, b), Math.max(a, b)));
  }

  private pairKey(a: number, b: number): number {
    return a * 0x4000000 + b;
  }

  /** Finds contacts at the current body poses. `gravity` is |g|; h the substep length. */
  update(h: number, gravity: number, slop: number, frictionScale: number): void {
    const { bodies, colliders, sorted, lo, hi, margin } = this;
    [this.previous, this.manifolds] = [this.manifolds, this.previous];
    this.previousCount = this.count;
    this.count = 0;
    this.pairCount = 0;
    this.lookup.clear();
    for (let i = 0; i < this.previousCount; i++) this.lookup.set(this.previous[i].key, i);

    // The gap a body can close within this step, plus the slop so that resting contacts never drop out.
    for (let i = 0; i < bodies.count; i++) {
      const speed = Math.hypot(bodies.v[3 * i], bodies.v[3 * i + 1], bodies.v[3 * i + 2]);
      const spin = Math.hypot(bodies.w[3 * i], bodies.w[3 * i + 1], bodies.w[3 * i + 2]);
      const fall = bodies.flags[i] & DYNAMIC ? gravity * Math.abs(bodies.gravityScale[i]) * h : 0;
      margin[i] = slop + (speed + fall + spin * bodies.reach[i]) * h;
    }
    for (let i = 0; i < colliders.length; i++) this.place(i);

    for (let i = 1; i < sorted.length; i++) {
      const c = sorted[i];
      const x = lo[3 * c];
      let k = i - 1;
      for (; k >= 0 && lo[3 * sorted[k]] > x; k--) sorted[k + 1] = sorted[k];
      sorted[k + 1] = c;
    }
    for (let i = 0; i < sorted.length; i++) {
      const c = sorted[i];
      const end = hi[3 * c];
      for (let k = i + 1; k < sorted.length; k++) {
        const d = sorted[k];
        if (lo[3 * d] > end) break;
        if (lo[3 * d + 1] > hi[3 * c + 1] || lo[3 * c + 1] > hi[3 * d + 1]) continue;
        if (lo[3 * d + 2] > hi[3 * c + 2] || lo[3 * c + 2] > hi[3 * d + 2]) continue;
        this.pair(Math.min(c, d), Math.max(c, d), h, slop, frictionScale);
      }
    }
    for (const plane of this.planes) for (let i = 0; i < sorted.length; i++) this.pair(sorted[i], plane, h, slop, frictionScale);
  }

  private place(i: number): void {
    const { bodies, lo, hi } = this;
    const c = this.colliders[i];
    const b = c.body;
    const { x, q } = bodies;
    const qx = q[4 * b];
    const qy = q[4 * b + 1];
    const qz = q[4 * b + 2];
    const qw = q[4 * b + 3];
    const [lx, ly, lz] = c.desc.pos;
    const tx = 2 * (qy * lz - qz * ly);
    const ty = 2 * (qz * lx - qx * lz);
    const tz = 2 * (qx * ly - qy * lx);
    c.p[0] = x[3 * b] + lx + qw * tx + qy * tz - qz * ty;
    c.p[1] = x[3 * b + 1] + ly + qw * ty + qz * tx - qx * tz;
    c.p[2] = x[3 * b + 2] + lz + qw * tz + qx * ty - qy * tx;
    const [rx, ry, rz, rw] = c.desc.rot;
    const ax = qw * rx + rw * qx + qy * rz - qz * ry;
    const ay = qw * ry + rw * qy + qz * rx - qx * rz;
    const az = qw * rz + rw * qz + qx * ry - qy * rx;
    const aw = qw * rw - qx * rx - qy * ry - qz * rz;
    const R = c.R;
    R[0] = 1 - 2 * (ay * ay + az * az);
    R[1] = 2 * (ax * ay - aw * az);
    R[2] = 2 * (ax * az + aw * ay);
    R[3] = 2 * (ax * ay + aw * az);
    R[4] = 1 - 2 * (ax * ax + az * az);
    R[5] = 2 * (ay * az - aw * ax);
    R[6] = 2 * (ax * az - aw * ay);
    R[7] = 2 * (ay * az + aw * ax);
    R[8] = 1 - 2 * (ax * ax + ay * ay);
    if (c.kind === SOLID_PLANE) return;
    const m = this.margin[b];
    for (let k = 0; k < 3; k++) {
      const extent =
        c.kind === SOLID_BOX || c.kind === SOLID_HULL
          ? Math.abs(R[3 * k]) * c.half[0] + Math.abs(R[3 * k + 1]) * c.half[1] + Math.abs(R[3 * k + 2]) * c.half[2]
          : Math.abs(R[3 * k + 1]) * c.half[1] + (c.kind === SOLID_CYLINDER ? c.radius * Math.sqrt(Math.max(0, 1 - R[3 * k + 1] ** 2)) : c.radius);
      lo[3 * i + k] = c.p[k] - extent - m;
      hi[3 * i + k] = c.p[k] + extent + m;
    }
  }

  private pair(i: number, j: number, h: number, slop: number, frictionScale: number): void {
    const { bodies, set } = this;
    const ca = this.colliders[i];
    const cb = this.colliders[j];
    const a = ca.body;
    const b = cb.body;
    if (a === b || !((bodies.flags[a] | bodies.flags[b]) & DYNAMIC)) return;
    const da = ca.desc;
    const db = cb.desc;
    if ((da.family !== 0 && da.family === db.family) || !(da.group & db.mask) || !(db.group & da.mask)) return;
    if (this.excluded.size > 0 && this.excluded.has(this.pairKey(Math.min(a, b), Math.max(a, b)))) return;
    this.pairCount++;
    if (collide(ca, cb, this.margin[a] + this.margin[b], set) === 0) return;

    let m = this.manifolds[this.count];
    if (m === undefined) this.manifolds.push((m = new Manifold(this.precision)));
    this.count++;
    m.key = this.pairKey(i, j);
    m.bodyA = a;
    m.bodyB = b;
    m.colliderA = i;
    m.colliderB = j;
    m.count = set.count;
    m.muS = Math.sqrt(da.frictionStatic * db.frictionStatic) * frictionScale;
    m.muD = Math.sqrt(da.frictionDynamic * db.frictionDynamic) * frictionScale;
    m.massScale = 1 / (bodies.invMass[a] + bodies.invMass[b]) / (h * h);
    const { basis, c } = m;
    const nx = set.n[0];
    const ny = set.n[1];
    const nz = set.n[2];
    // Orthonormal basis from one vector; continuous except when n crosses the horizontal plane.
    const s = ny >= 0 ? 1 : -1;
    const u = -1 / (s + ny);
    const w = nx * nz * u;
    const tx = 1 + s * nx * nx * u;
    const ty = -s * nx;
    const tz = s * w;
    basis[0] = nx;
    basis[1] = ny;
    basis[2] = nz;
    basis[3] = tx;
    basis[4] = ty;
    basis[5] = tz;
    basis[6] = ny * tz - nz * ty;
    basis[7] = nz * tx - nx * tz;
    basis[8] = nx * ty - ny * tx;

    const found = this.lookup.get(m.key);
    const old = found === undefined ? undefined : this.previous[found];
    // Contacts whose feature id changed inherit from an unclaimed old contact this close to them.
    const near = 0.1 * Math.min(ca.bound, cb.bound);
    let claimed = 0;
    for (let k = 0; k < set.count; k++) {
      const o = k * CONTACT_STRIDE;
      m.feature[k] = set.feature[k];
      for (let d = 0; d < 3; d++) {
        c[o + RA + d] = set.pA[3 * k + d] - bodies.x[3 * a + d];
        c[o + RB + d] = set.pB[3 * k + d] - bodies.x[3 * b + d];
      }
      c[o + C0] = set.depth[k] - slop;
      c.fill(0, o + C0 + 1, o + CONTACT_STRIDE);
      // A contact without history starts out sticking. The step releases it if the static bound does not hold it.
      c[o + STICK] = 1;
      if (old === undefined) continue;
      for (let p = 0; p < old.count; p++) {
        if (old.feature[p] !== set.feature[k] || claimed & (1 << p)) continue;
        claimed |= 1 << p;
        inherit(m, o, old, p * CONTACT_STRIDE);
        m.feature[k] |= MATCHED;
        break;
      }
    }
    if (old === undefined) return;
    for (let k = 0; k < m.count; k++) {
      if (m.feature[k] & MATCHED) {
        m.feature[k] &= ~MATCHED;
        continue;
      }
      const o = k * CONTACT_STRIDE;
      let best = near * near;
      let from = -1;
      for (let p = 0; p < old.count; p++) {
        if (claimed & (1 << p)) continue;
        const q = p * CONTACT_STRIDE;
        const d2 = (c[o] - old.c[q]) ** 2 + (c[o + 1] - old.c[q + 1]) ** 2 + (c[o + 2] - old.c[q + 2]) ** 2;
        if (d2 < best) {
          best = d2;
          from = p;
        }
      }
      if (from < 0) continue;
      claimed |= 1 << from;
      inherit(m, o, old, from * CONTACT_STRIDE);
    }
  }
}

const MATCHED = 0x80000000;

/** Carries force, stiffness and static-friction slip from an old contact to a new one (Sec. 3.3 and 3.7). */
function inherit(m: Manifold, o: number, old: Manifold, p: number): void {
  const { c, basis: e } = m;
  const { c: oc, basis: oe } = old;
  // Forces and slip are vectors in space; the basis may have turned since the last step.
  for (let row = 0; row < 3; row++) {
    let lambda = 0;
    let slip = 0;
    for (let k = 0; k < 3; k++) {
      const along = e[3 * row] * oe[3 * k] + e[3 * row + 1] * oe[3 * k + 1] + e[3 * row + 2] * oe[3 * k + 2];
      lambda += along * oc[p + LAMBDA + k];
      if (k > 0) slip += along * oc[p + ERR + k];
    }
    c[o + LAMBDA + row] = row === 0 ? Math.max(0, lambda) : lambda;
    if (row > 0 && oc[p + STICK] === 1) c[o + C0 + row] = slip;
  }
  c[o + KN] = oc[p + KN];
  c[o + KT] = oc[p + KT];
  c[o + STICK] = oc[p + STICK];
}
