// TypeScript mirror of wgsl/types.wgsl, plus the packers that turn a SceneDesc into GPU bytes.
// Every offset is in 32-bit words. tests/gpu/layout.test.ts compares them with what WGSL reports.

import type { BendDesc, BodyDesc, ColliderDesc, JointDesc, Quat, SceneDesc, SolverParams, SpringDesc, TetDesc, Vec3 } from '../scene/types.ts';
import { solidTriangles, THREAD_SHARE, type SolidTriangles } from '../scene/mesh.ts';
import { hullOf, hullRadius, hullReach, hullTriangles } from '../math/hull.ts';
import { HullTable } from './hulls.ts';
import { carriedMass, loadPath } from '../sim/carried-mass.ts';
import { NUMERICS } from '../sim/defaults.ts';

export const NONE = 0xffffffff;
export const MAX_COLORS = 32;
export const JACOBI_COLOR = 31;
export const PLANE_BIT = 0x40000000;
/** With PLANE_BIT unset: collider B of a contact is a triangle of a solid surface. */
export const TRIANGLE_BIT = 0x20000000;

export const PF = { VBD: 1, RESCALE: 2, POST_STABILIZE: 4 } as const;
export const BF = { DYNAMIC: 1, KINEMATIC: 2, PARTICLE: 4, DEAD: 8 } as const;
export const SHAPE = { BOX: 0, SPHERE: 1, CAPSULE: 2, PLANE: 3, CYLINDER: 4, HULL: 7 } as const;
export const JF = {
  LIN_X: 1, LIN_Y: 2, LIN_Z: 4, SLIDER_LIMIT: 8, ANG_SHIFT: 4,
  HINGE_LIMIT: 64, MOTOR: 128, LIN_HARD: 256, ANG_HARD: 512, BROKEN: 1024, COLLIDE: 2048,
} as const;
export const ANG_MODE = { free: 0, fixed: 1, hinge: 2, cone: 3 } as const;
export const SF = { SPRING: 0, ROPE: 1, ROD: 2, BROKEN: 256, FIRM: 512 } as const;
export const ADJ = { TAG_SHIFT: 30, INDEX_MASK: 0x3fffffff, JOINT: 0, SPRING: 1, TET: 2, BEND: 3 } as const;
export const CNT = {
  PAIRS_BOX: 0, PAIRS_OTHER: 1, MANIFOLDS: 2, CONTACTS: 3, PREV_MANIFOLDS: 4,
  COLORS: 5, JACOBI: 6, PAIRS_DROPPED: 7, MANIFOLDS_DROPPED: 8, PAIRS_MESH: 9, MESH_DROPPED: 10, COUNT: 16,
} as const;
export const IA = { PAIRS_BOX: 0, PAIRS_OTHER: 1, MANIFOLDS: 2, PREV_MANIFOLDS: 3, HASH: 4, PAIRS_MESH: 5, COLOR0: 8, COUNT: 40 } as const;

/** Strides in words. */
export const PARAMS_WORDS = 64;
export const POSE_WORDS = 8;
export const VELOCITY_WORDS = 12;
export const BODY_WORDS = 24;
export const COLLIDER_WORDS = 20;
export const AABB_WORDS = 8;
export const CONTACT_WORDS = 16;
export const MANIFOLD_WORDS = 76;
export const JOINT_WORDS = 56;
export const SPRING_WORDS = 24;
export const TET_WORDS = 20;
/** A triangle of a solid surface, see wgsl/mesh.wgsl. */
export const TRIANGLE_WORDS = 20;

export const PARAMS = {
  gravity: 0, dt: 3, invDt: 4, alpha: 5, beta: 6, gamma: 7, kStart: 8, kMax: 9, vbdStiffness: 10, contactSlop: 11,
  flags: 12, bodyCount: 13, colliderCount: 14, planeCount: 15, jointCount: 16, springCount: 17, tetCount: 18, colorLimit: 19,
  pairCapacity: 20, manifoldCapacity: 21, hashMask: 22, tick: 23, frictionScale: 24, linearDamping: 25, angularDamping: 26,
  bvhLeafCount: 27, adjStaticOffsets: 28, adjStaticEntries: 29, adjContactOffsets: 30, adjContactEntries: 31,
  grabBody: 32, grabStiffness: 33, grabDamping: 34, grabMaxForce: 35, grabAnchor: 36, adjExcludeOffsets: 39, grabTarget: 40, adjExcludeEntries: 43, contactAlpha: 44,
  grabTurnX: 45, grabTurnY: 46, grabTurnZ: 47,
  triangleCount: 48, adjTriangles: 49, meshPairs: 50, meshPairCapacity: 51, wind: 52, airDensity: 55, time: 56, bendCount: 57, airTriangleCount: 58, drift: 60,
} as const;
export const BODY = { x0p: 0, mass: 3, x0q: 4, yp: 8, gravityScale: 11, yr: 12, inertia: 16, radius: 19, flags: 20 } as const;
export const COLLIDER = { lp: 0, radius: 3, lq: 4, half: 8, bound: 11, body: 12, shape: 13, groupMask: 14, family: 15, friction: 16, hull: 18, sizes: 19 } as const;
/** Of a vertex of a solid surface, which is a sphere: where it lies on the flat sheet (restOf() in mesh_pairs.wgsl). In place of the words for hulls. */
export const COLLIDER_REST = COLLIDER.hull;
export const CONTACT = { rA: 0, lambdaN: 3, rB: 4, lambdaT: 7, c0: 8, lambdaB: 11, kN: 12, kT: 13, kB: 14, feature: 15 } as const;
export const MANIFOLD = { bodyA: 0, bodyB: 1, colliderA: 2, colliderB: 3, n: 4, count: 7, friction: 8, massScale: 10, contacts: 12 } as const;
export const JOINT = {
  bodyA: 0, bodyB: 1, flags: 2, mass: 3, rA: 4, breakForce: 7, rB: 8, breakTorque: 11, qA: 12, qB: 16, limits: 20,
  swing: 24, motorSpeed: 25, motorMaxTorque: 26, massScale: 27, stiffLin: 28, stiffAng: 29, angScale: 30, peak: 31,
  lamLin: 32, lamAng: 36, kLin: 40, kAng: 44, c0Lin: 48, c0Ang: 52,
} as const;
export const SPRING = {
  bodyA: 0, bodyB: 1, flags: 2, material: 3, rA: 4, rest: 7, rB: 8, stiffness: 11,
  damping: 12, breakForce: 13, radius: 14, massScale: 15, lambda: 16, k: 17, c0: 18, load: 19, reel: 20,
} as const;
export const TET = { v: 0, dm0: 4, volume: 7, dm1: 8, mu: 11, dm2: 12, lambda: 15, damping: 16, lam: 17, k: 18, c0: 19 } as const;

/**
 * A bend element lies in the buffer of the tetrahedra, behind the last one: PARAMS.tetCount + i. `springs` are numbers in f32, -1 for none: the words of
 * a Tet there are floats, and the bits of an index would not be sure to survive being loaded as one.
 */
export const BEND = { v: 0, weights: 4, stiffness: 8, damping: 9, springs: 10 } as const;

/** f32 / u32 views over one allocation. */
export class Words {
  readonly f: Float32Array<ArrayBuffer>;
  readonly u: Uint32Array<ArrayBuffer>;
  constructor(readonly count: number) {
    this.f = new Float32Array(count);
    this.u = new Uint32Array(this.f.buffer);
  }
}

/** Finite stand-in for Infinity in f32 comparisons. */
const big = (x: number): number => (Number.isFinite(x) ? x : 3e38);

export function boundingRadius(c: ColliderDesc): number {
  switch (c.shape.type) {
    case 'box': return Math.hypot(...c.shape.half);
    case 'sphere': return c.shape.radius;
    case 'capsule': return c.shape.radius + c.shape.halfLength;
    case 'cylinder': return Math.hypot(c.shape.radius, c.shape.halfLength);
    case 'hull': return hullRadius(c.shape.points);
    case 'plane': return Infinity;
  }
}

export function isParticle(b: BodyDesc): boolean {
  return b.motion === 'dynamic' && b.inertia[0] === 0 && b.inertia[1] === 0 && b.inertia[2] === 0;
}

export function bodyFlags(b: BodyDesc): number {
  if (b.motion === 'static') return 0;
  if (b.motion === 'kinematic') return BF.KINEMATIC;
  return BF.DYNAMIC | (isParticle(b) ? BF.PARTICLE : 0);
}

export function packPose(out: Float32Array, at: number, pos: Vec3, rot: Quat): void {
  out[at] = pos[0]; out[at + 1] = pos[1]; out[at + 2] = pos[2]; out[at + 3] = 0;
  out[at + 4] = rot[0]; out[at + 5] = rot[1]; out[at + 6] = rot[2]; out[at + 7] = rot[3];
}

export function packVelocity(out: Float32Array, at: number, lin: Vec3, ang: Vec3): void {
  out.set(lin, at); out[at + 3] = 0;
  out.set(ang, at + 4); out[at + 7] = 0;
  out.set(lin, at + 8); out[at + 11] = 0;
}

export function packBody(w: Words, at: number, b: BodyDesc, radius: number): void {
  const dynamic = b.motion === 'dynamic';
  packPose(w.f, at + BODY.x0p, b.pos, b.rot);
  w.f[at + BODY.mass] = dynamic ? b.mass : 0;
  w.f[at + BODY.gravityScale] = b.gravityScale;
  w.f.set(dynamic ? b.inertia : [0, 0, 0], at + BODY.inertia);
  w.f[at + BODY.radius] = radius;
  w.u[at + BODY.flags] = bodyFlags(b);
}

/** `hull` is where the record of its hull begins, in vec4f from the start of the collider buffer (HullStore). */
export function packCollider(w: Words, at: number, c: ColliderDesc, hull = 0): void {
  const s = c.shape;
  w.f.set(c.pos, at + COLLIDER.lp);
  w.f[at + COLLIDER.radius] = 'radius' in s ? s.radius : 0;
  w.f.set(c.rot, at + COLLIDER.lq);
  w.f.set(s.type === 'box' ? s.half : s.type === 'hull' ? hullReach(s.points) : [0, 'halfLength' in s ? s.halfLength : 0, 0], at + COLLIDER.half);
  w.f[at + COLLIDER.bound] = big(boundingRadius(c));
  w.u[at + COLLIDER.body] = c.body;
  w.u[at + COLLIDER.shape] = { box: SHAPE.BOX, sphere: SHAPE.SPHERE, capsule: SHAPE.CAPSULE, plane: SHAPE.PLANE, cylinder: SHAPE.CYLINDER, hull: SHAPE.HULL }[s.type];
  if (s.type === 'hull') {
    const h = hullOf(s.points);
    w.u[at + COLLIDER.hull] = hull;
    w.u[at + COLLIDER.sizes] = (h.vertices.length | (h.faces.length << 8) | (h.edges.length << 16) | (hullTriangles(h) << 24)) >>> 0;
  }
  w.u[at + COLLIDER.groupMask] = ((c.group & 0xffff) | ((c.mask & 0xffff) << 16)) >>> 0;
  w.u[at + COLLIDER.family] = c.family;
  w.f[at + COLLIDER.friction] = c.frictionStatic;
  w.f[at + COLLIDER.friction + 1] = c.frictionDynamic;
}

export const inverseMasses = (bodies: readonly BodyDesc[]): number[] => bodies.map((b) => (b.motion === 'dynamic' ? 1 / b.mass : 0));

const effectiveMass = (a: BodyDesc, b: BodyDesc): number => {
  const inv = (a.motion === 'dynamic' ? 1 / a.mass : 0) + (b.motion === 'dynamic' ? 1 / b.mass : 0);
  return inv > 0 ? 1 / inv : 0;
};
const effectiveInertia = (a: BodyDesc, b: BodyDesc): number => {
  const mean = (d: BodyDesc) => (d.inertia[0] + d.inertia[1] + d.inertia[2]) / 3;
  const inv = (a.motion === 'dynamic' && !isParticle(a) ? 1 / mean(a) : 0) + (b.motion === 'dynamic' && !isParticle(b) ? 1 / mean(b) : 0);
  return inv > 0 ? 1 / inv : 0;
};

/** `h` is the substep length: massScale and angScale are effective mass / h^2. `mass` is what hangs on the joint, see carriedMass. */
export function packJoint(w: Words, at: number, j: JointDesc, bodies: readonly BodyDesc[], h: number, mass: number): void {
  const a = bodies[j.bodyA]!, b = bodies[j.bodyB]!;
  let flags = (j.linear[0] ? JF.LIN_X : 0) | (j.linear[1] ? JF.LIN_Y : 0) | (j.linear[2] ? JF.LIN_Z : 0);
  if (j.sliderLimit) flags |= JF.SLIDER_LIMIT;
  flags |= ANG_MODE[j.angular.type] << JF.ANG_SHIFT;
  if (!Number.isFinite(j.linearStiffness)) flags |= JF.LIN_HARD;
  if (!Number.isFinite(j.angularStiffness)) flags |= JF.ANG_HARD;
  if (j.collide) flags |= JF.COLLIDE;
  let lo = 0, hi = 0;
  if (j.angular.type === 'hinge') {
    if (j.angular.limit) { flags |= JF.HINGE_LIMIT; [lo, hi] = j.angular.limit; }
    if (j.angular.motor) {
      flags |= JF.MOTOR;
      w.f[at + JOINT.motorSpeed] = j.angular.motor.speed;
      w.f[at + JOINT.motorMaxTorque] = j.angular.motor.maxTorque;
    }
  } else if (j.angular.type === 'cone') {
    [lo, hi] = j.angular.twist;
    w.f[at + JOINT.swing] = j.angular.swing;
  }
  w.u[at + JOINT.bodyA] = j.bodyA;
  w.u[at + JOINT.bodyB] = j.bodyB;
  w.u[at + JOINT.flags] = flags;
  w.f.set(j.anchorA, at + JOINT.rA);
  w.f[at + JOINT.breakForce] = big(j.breakForce);
  w.f.set(j.anchorB, at + JOINT.rB);
  w.f[at + JOINT.breakTorque] = big(j.breakTorque);
  w.f.set(j.frameA, at + JOINT.qA);
  w.f.set(j.frameB, at + JOINT.qB);
  w.f.set([lo, hi, j.sliderLimit?.[0] ?? 0, j.sliderLimit?.[1] ?? 0], at + JOINT.limits);
  w.f[at + JOINT.massScale] = effectiveMass(a, b) / (h * h);
  w.f[at + JOINT.angScale] = effectiveInertia(a, b) / (h * h);
  w.f[at + JOINT.mass] = mass;
  // Hard rows have no k*. Their slots hold the running means of the force and torque instead.
  w.f[at + JOINT.stiffLin] = Number.isFinite(j.linearStiffness) ? j.linearStiffness : NUMERICS.refAcceleration * mass;
  w.f[at + JOINT.stiffAng] = Number.isFinite(j.angularStiffness) ? j.angularStiffness : 0;
}

/** `mass` is what hangs on a rope or rod. */
export function packSpring(w: Words, at: number, s: SpringDesc, bodies: readonly BodyDesc[], h: number, mass: number): void {
  w.u[at + SPRING.bodyA] = s.bodyA;
  w.u[at + SPRING.bodyB] = s.bodyB;
  w.u[at + SPRING.flags] = { spring: SF.SPRING, rope: SF.ROPE, rod: SF.ROD }[s.mode] | (s.firm ? SF.FIRM : 0);
  w.u[at + SPRING.material] = s.material;
  w.f.set(s.anchorA, at + SPRING.rA);
  w.f[at + SPRING.rest] = s.rest;
  w.f.set(s.anchorB, at + SPRING.rB);
  // Ropes and rods have neither k* nor damping. They keep the mass and the running mean of their tension there.
  w.f[at + SPRING.stiffness] = s.mode === 'spring' ? big(s.stiffness) : mass;
  w.f[at + SPRING.damping] = s.mode === 'spring' ? s.damping : NUMERICS.refAcceleration * mass;
  w.f[at + SPRING.breakForce] = big(s.breakForce);
  w.f[at + SPRING.radius] = s.radius;
  w.f[at + SPRING.massScale] = effectiveMass(bodies[s.bodyA]!, bodies[s.bodyB]!) / (h * h);
}

/** Returns false for a degenerate (zero-volume) element, which is skipped. Orientation is fixed by swapping two vertices. */
export function packTet(w: Words, at: number, t: TetDesc, bodies: readonly BodyDesc[]): boolean {
  let [i0, i1, i2, i3] = t.bodies;
  const corner = (body: number): Vec3 => t.rest?.[t.bodies.indexOf(body)] ?? bodies[body]!.pos;
  const sub = (a: number, b: number): Vec3 => {
    const p = corner(a), q = corner(b);
    return [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  };
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  let e1 = sub(i1, i0), e2 = sub(i2, i0), e3 = sub(i3, i0);
  let det = dot(e1, cross(e2, e3));
  if (det < 0) { [i2, i3] = [i3, i2]; [e2, e3] = [e3, e2]; det = -det; }
  if (det < 1e-12) return false;
  // Rows of Dm^-1 are cross products / det; the struct wants columns.
  const r0 = cross(e2, e3), r1 = cross(e3, e1), r2 = cross(e1, e2);
  w.u.set([i0, i1, i2, i3], at + TET.v);
  for (let c = 0; c < 3; c++) w.f.set([r0[c]! / det, r1[c]! / det, r2[c]! / det], at + TET.dm0 + c * 4);
  w.f[at + TET.volume] = det / 6;
  w.f[at + TET.mu] = t.mu;
  w.f[at + TET.lambda] = t.lambda;
  w.f[at + TET.damping] = t.damping;
  return true;
}

export function packBend(w: Words, at: number, b: BendDesc): void {
  w.u.set(b.bodies, at + BEND.v);
  w.f.set(b.weights, at + BEND.weights);
  w.f[at + BEND.stiffness] = b.stiffness;
  w.f[at + BEND.damping] = b.damping;
  w.f.set(b.springs.map((s) => (s === NONE ? -1 : s)), at + BEND.springs);
}

export interface StaticAdjacency {
  /** N + 1 offsets, relative to the start of `entries`. */
  offsets: Uint32Array;
  /** tag << 30 | index */
  entries: Uint32Array;
}

/** CSR of joints, springs, tets and bends per body. Static bodies get entries too; the solver never visits them. */
export function buildStaticAdjacency(
  bodyCapacity: number,
  joints: readonly Pick<JointDesc, 'bodyA' | 'bodyB'>[],
  springs: readonly Pick<SpringDesc, 'bodyA' | 'bodyB'>[],
  tets: readonly Pick<TetDesc, 'bodies'>[],
  bends: readonly Pick<BendDesc, 'bodies' | 'weights'>[] = [],
): StaticAdjacency {
  const offsets = new Uint32Array(bodyCapacity + 1);
  const each = (visit: (body: number, entry: number) => void): void => {
    joints.forEach((j, i) => { visit(j.bodyA, i); visit(j.bodyB, i); });
    springs.forEach((s, i) => { visit(s.bodyA, ((ADJ.SPRING << 30) | i) >>> 0); visit(s.bodyB, ((ADJ.SPRING << 30) | i) >>> 0); });
    tets.forEach((t, i) => { for (const v of t.bodies) visit(v, ((ADJ.TET << 30) | i) >>> 0); });
    bends.forEach((b, i) => { for (let c = 0; c < 4; c++) if (b.weights[c] !== 0) visit(b.bodies[c]!, ((ADJ.BEND << 30) | (tets.length + i)) >>> 0); });
  };
  each((body) => { offsets[body + 1]!++; });
  for (let i = 0; i < bodyCapacity; i++) offsets[i + 1]! += offsets[i]!;
  const entries = new Uint32Array(offsets[bodyCapacity]!);
  const cursor = offsets.slice();
  each((body, entry) => { entries[cursor[body]!++] = entry; });
  return { offsets, entries };
}

/** CSR of collision-excluded partners: both directions of every joint without `collide`, broken ones too (wgsl/exclusions.wgsl). */
export function buildExclusions(bodyCapacity: number, joints: readonly Pick<JointDesc, 'bodyA' | 'bodyB' | 'collide'>[]): StaticAdjacency {
  const offsets = new Uint32Array(bodyCapacity + 1);
  const live = joints.filter((j) => !j.collide);
  for (const j of live) { offsets[j.bodyA + 1]!++; offsets[j.bodyB + 1]!++; }
  for (let i = 0; i < bodyCapacity; i++) offsets[i + 1]! += offsets[i]!;
  const entries = new Uint32Array(offsets[bodyCapacity]!);
  const cursor = offsets.slice();
  for (const j of live) { entries[cursor[j.bodyA]!++] = j.bodyB; entries[cursor[j.bodyB]!++] = j.bodyA; }
  return { offsets, entries };
}

/** Bit 15 of the group marks the vertices of solid surfaces, whose colliders only touch planes (wgsl/pairs_traverse.wgsl). */
const SURFACE_GROUP = 0x8000;
const MESH = { SELF: 8, CLOSED: 16 } as const;

/** The records of wgsl/mesh.wgsl. */
export function packTriangles(m: SolidTriangles): Words {
  const w = new Words(m.count * TRIANGLE_WORDS);
  for (let t = 0; t < m.count; t++) {
    const at = t * TRIANGLE_WORDS, solid = m.solids[m.solidOf[t]!]!, rest = m.rest.subarray(6 * t, 6 * t + 6);
    w.u.set(m.corners.subarray(3 * t, 3 * t + 3), at);
    w.u[at + 3] = (solid.self ? MESH.SELF : 0) | (m.closed[t] ? MESH.CLOSED : 0);
    w.u.set(m.twins.subarray(3 * t, 3 * t + 3), at + 4);
    w.u[at + 7] = solid.family;
    w.u.set(m.tears.subarray(3 * t, 3 * t + 3), at + 8);
    w.f[at + 11] = solid.friction;
    w.f.set(rest, at + 12);
    w.f[at + 18] = solid.radius;
    w.f[at + 19] = THREAD_SHARE * (solid.stiffness ?? 0);
  }
  return w;
}

export interface PackedScene {
  poses: Words;
  velocities: Words;
  bodies: Words;
  /** Broadphase colliders, planes removed. */
  colliders: Words;
  colliderCount: number;
  planes: Words;
  planeCount: number;
  joints: Words;
  springs: Words;
  /** The bend elements lie behind the tetrahedra. */
  tets: Words;
  /** Degenerate tets are dropped, so this can be lower than scene.tets.length. */
  tetCount: number;
  liveTets: TetDesc[];
  mesh: SolidTriangles;
  triangles: Words;
  /** The hulls of its colliders and visuals. */
  hulls: HullTable;
}

/** Packs exactly the scene's own objects; capacity padding is the buffer owner's job. `hullBase`: where the records of hulls begin in the collider buffer, in vec4f. */
export function packScene(scene: SceneDesc, h: number, hullBase = 0): PackedScene {
  const hulls = new HullTable();
  const n = scene.bodies.length;
  const radius = new Float64Array(n);
  for (const c of scene.colliders) {
    if (c.shape.type === 'plane') continue;
    radius[c.body] = Math.max(radius[c.body]!, Math.hypot(...c.pos) + boundingRadius(c));
  }
  const poses = new Words(n * POSE_WORDS), velocities = new Words(n * VELOCITY_WORDS), bodies = new Words(n * BODY_WORDS);
  scene.bodies.forEach((b, i) => {
    packPose(poses.f, i * POSE_WORDS, b.pos, b.rot);
    packVelocity(velocities.f, i * VELOCITY_WORDS, b.linVel, b.angVel);
    packBody(bodies, i * BODY_WORDS, b, radius[i]!);
  });
  const solid = scene.colliders.filter((c) => c.shape.type !== 'plane');
  const flat = scene.colliders.filter((c) => c.shape.type === 'plane');
  const colliders = new Words(solid.length * COLLIDER_WORDS), planes = new Words(flat.length * COLLIDER_WORDS);
  solid.forEach((c, i) => packCollider(colliders, i * COLLIDER_WORDS, c, c.shape.type === 'hull' ? hullBase + hulls.add(c.shape.points) : 0));
  for (const v of scene.visuals) if (v.shape.type === 'hull') hulls.add(v.shape.points);
  flat.forEach((c, i) => packCollider(planes, i * COLLIDER_WORDS, c));
  const mesh = solidTriangles(scene);
  if (mesh.count > 0) {
    const rest = new Map<number, number>();
    mesh.corners.forEach((body, i) => rest.set(body, 2 * i));
    solid.forEach((c, i) => {
      const from = rest.get(c.body);
      if (from === undefined) return;
      colliders.f.set(mesh.rest.subarray(from, from + 2), i * COLLIDER_WORDS + COLLIDER_REST);
      colliders.u[i * COLLIDER_WORDS + COLLIDER.groupMask]! |= SURFACE_GROUP;
    });
  }
  const mass = carriedMass(inverseMasses(scene.bodies), loadPath(scene.joints, scene.springs));
  const joints = new Words(scene.joints.length * JOINT_WORDS);
  scene.joints.forEach((j, i) => packJoint(joints, i * JOINT_WORDS, j, scene.bodies, h, mass[i]!));
  const springs = new Words(scene.springs.length * SPRING_WORDS);
  scene.springs.forEach((s, i) => packSpring(springs, i * SPRING_WORDS, s, scene.bodies, h, mass[scene.joints.length + i]!));
  const bends = scene.bends ?? [], tets = new Words((scene.tets.length + bends.length) * TET_WORDS);
  const liveTets: TetDesc[] = [];
  for (const t of scene.tets) if (packTet(tets, liveTets.length * TET_WORDS, t, scene.bodies)) liveTets.push(t);
  bends.forEach((b, i) => packBend(tets, (liveTets.length + i) * TET_WORDS, b));
  return {
    poses, velocities, bodies, colliders, colliderCount: solid.length, planes, planeCount: flat.length,
    joints, springs, tets, tetCount: liveTets.length, liveTets, mesh, triangles: packTriangles(mesh), hulls,
  };
}

/** Words of Params that describe the buffers of one engine and not the world in them. */
const ENGINE_WORDS: ReadonlySet<number> = new Set([
  PARAMS.pairCapacity, PARAMS.manifoldCapacity, PARAMS.hashMask, PARAMS.adjStaticOffsets, PARAMS.adjStaticEntries, PARAMS.adjContactOffsets,
  PARAMS.adjContactEntries, PARAMS.adjExcludeOffsets, PARAMS.adjExcludeEntries,
  PARAMS.adjTriangles, PARAMS.meshPairs, PARAMS.meshPairCapacity,
]);

/** Takes over counts, solver parameters and the grab from another engine or an earlier moment. */
export function adoptParams(to: Uint32Array, from: Uint32Array): void {
  for (let i = 0; i < PARAMS_WORDS; i++) if (!ENGINE_WORDS.has(i)) to[i] = from[i]!;
}

/** Writes the solver-parameter half of the uniform; the owner fills in counts, capacities and adjacency offsets. */
export function packParams(w: Words, p: SolverParams): void {
  const h = p.dt / p.substeps;
  w.f.set(p.gravity, PARAMS.gravity);
  w.f[PARAMS.dt] = h;
  w.f[PARAMS.invDt] = 1 / h;
  w.f[PARAMS.alpha] = p.alpha;
  w.f[PARAMS.contactAlpha] = p.contactAlpha;
  w.f[PARAMS.beta] = p.beta;
  w.f[PARAMS.gamma] = p.gamma;
  w.f[PARAMS.kStart] = p.kStart;
  w.f[PARAMS.kMax] = p.kMax;
  w.f[PARAMS.vbdStiffness] = p.vbdStiffness;
  w.f[PARAMS.contactSlop] = p.contactSlop;
  w.u[PARAMS.flags] = (p.method === 'vbd' ? PF.VBD : 0) | (p.stiffnessRescaling ? PF.RESCALE : 0) | (p.postStabilize ? PF.POST_STABILIZE : 0);
  w.f[PARAMS.frictionScale] = p.frictionScale;
  w.f[PARAMS.linearDamping] = p.linearDamping;
  w.f[PARAMS.angularDamping] = p.angularDamping;
  w.f.set(p.wind, PARAMS.wind);
  w.f[PARAMS.airDensity] = p.airDensity;
}
