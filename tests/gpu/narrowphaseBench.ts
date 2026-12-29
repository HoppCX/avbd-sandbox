import { expect } from 'vitest';
import { compiled } from '../../src/gpu/compile.ts';
import { WorldBuffers, nextPow2, planCapacities } from '../../src/gpu/buffers.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { BODY_WORDS, CNT, CONTACT, CONTACT_WORDS, IA, MANIFOLD, MANIFOLD_WORDS, NONE, PARAMS, PLANE_BIT, POSE_WORDS } from '../../src/gpu/layout.ts';
import { Narrowphase } from '../../src/gpu/passes/narrowphase.ts';
import { hullOf } from '../../src/math/hull.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import type { ColliderDesc, JointDesc, Motion, Quat, SceneDesc, Shape, SolverParams, Vec3 } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import { deviceErrors, testDevice } from './helpers.ts';

/** One body with one collider. Collider index = body index = position in the list; planes come after the solids. */
export interface Solid {
  shape: Shape;
  pos: Vec3;
  rot?: Quat;
  /** Collider pose in the body frame. */
  localPos?: Vec3;
  localRot?: Quat;
  mass?: number;
  motion?: Motion;
  friction?: [number, number];
  group?: number;
  mask?: number;
  family?: number;
}

export interface BenchOptions {
  pairs?: [number, number][];
  /** Speculative margin per body; a pair sees twice this. */
  margin?: number;
  params?: Partial<SolverParams>;
  manifoldCapacity?: number;
  joints?: JointDesc[];
}

export interface ContactOut {
  /** World witness points. */
  pA: Vec3;
  pB: Vec3;
  rA: Vec3;
  rB: Vec3;
  c0: Vec3;
  /** n, t, b components. */
  lambda: Vec3;
  k: Vec3;
  feature: number;
  stick: boolean;
  /** Depth with the slop added back. */
  depth: number;
}

export interface ManifoldOut {
  /** Index in the manifold buffer. */
  slot: number;
  bodyA: number;
  bodyB: number;
  colliderA: number;
  colliderB: number;
  n: Vec3;
  friction: [number, number];
  massScale: number;
  contacts: ContactOut[];
}

/** The WGSL basisOf, for turning (n, t, b) components into world vectors. */
export function basisOf(n: Vec3): [Vec3, Vec3, Vec3] {
  const s = n[1] >= 0 ? 1 : -1, a = -1 / (s + n[1]), b = n[0] * n[2] * a;
  const t: Vec3 = [1 + s * n[0] * n[0] * a, -s * n[0], s * b];
  return [n, t, v3.cross(n, t)];
}

export function toWorld(n: Vec3, c: Vec3): Vec3 {
  const [e0, e1, e2] = basisOf(n);
  return v3.add(v3.scale(e0, c[0]), v3.add(v3.scale(e1, c[1]), v3.scale(e2, c[2])));
}

const lift = (s: Solid): ColliderDesc => ({
  body: 0, shape: s.shape, pos: s.localPos ?? [0, 0, 0], rot: s.localRot ?? [0, 0, 0, 1],
  frictionStatic: s.friction?.[0] ?? 0.6, frictionDynamic: s.friction?.[1] ?? 0.5,
  group: s.group ?? 1, mask: s.mask ?? 0xffff, family: s.family ?? 0,
});

/** Runs the narrowphase alone: pairs and counters are written here, no broadphase or solver involved. */
export class Bench {
  private current: 0 | 1 = 0;
  /** x^t of the last run, which the init pass would have left in bodies[].x0*. */
  private last: { pos: Vec3; rot: Quat }[];
  counters = new Uint32Array(CNT.COUNT);

  private constructor(
    readonly device: GPUDevice, readonly buffers: WorldBuffers, readonly narrowphase: Narrowphase, readonly solids: Solid[],
    private margin: number,
  ) {
    this.last = solids.map((s) => ({ pos: s.pos, rot: s.rot ?? [0, 0, 0, 1] }));
  }

  static async create(solids: Solid[], options: BenchOptions = {}): Promise<Bench> {
    const device = await testDevice();
    const scene: SceneDesc = {
      bodies: solids.map((s) => ({
        pos: s.pos, rot: s.rot ?? [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0],
        motion: s.motion ?? (s.shape.type === 'plane' ? 'static' : 'dynamic'), mass: s.mass ?? 1, inertia: [1, 1, 1], gravityScale: 1,
      })),
      colliders: solids.map((s, i) => ({ ...lift(s), body: i })),
      visuals: [], materials: [], joints: options.joints ?? [], springs: [], tets: [], surfaces: [],
      camera: { target: [0, 0, 0], distance: 5, yaw: 0, pitch: 0 }, params: {}, spawnHeadroom: 0,
    };
    const caps = planCapacities(scene, device.limits.maxStorageBufferBindingSize);
    if (options.manifoldCapacity) {
      caps.manifolds = options.manifoldCapacity;
      caps.hash = nextPow2(2 * caps.manifolds);
    }
    const buffers = new WorldBuffers(device, scene, caps, { ...DEFAULT_PARAMS, ...options.params });
    const narrowphase = Narrowphase.create(device, buffers);
    await compiled(device);
    const bench = new Bench(device, buffers, narrowphase, solids, options.margin ?? 0.02);
    bench.setPairs(options.pairs ?? []);
    return bench;
  }

  setPairs(list: [number, number][]): void {
    const box = (i: number): boolean => this.solids[i]!.shape.type === 'box';
    const boxes = list.filter(([a, b]) => box(a) && box(b)), others = list.filter(([a, b]) => !(box(a) && box(b)));
    const words = new Uint32Array(this.buffers.caps.pairs * 2).fill(NONE);
    boxes.forEach(([a, b], i) => words.set([Math.min(a, b), Math.max(a, b)], i * 2));
    others.forEach(([a, b], i) => words.set([Math.min(a, b), Math.max(a, b)], (this.buffers.caps.pairs - 1 - i) * 2));
    this.device.queue.writeBuffer(this.buffers.pairs, 0, words);
    this.device.queue.writeBuffer(this.buffers.counters, CNT.PAIRS_BOX * 4, new Uint32Array([boxes.length, others.length]));
  }

  move(body: number, pos: Vec3, rot: Quat = this.solids[body]!.rot ?? [0, 0, 0, 1]): void {
    this.solids[body] = { ...this.solids[body]!, pos, rot };
  }

  /** One narrowphase step at the current poses. */
  async run(): Promise<ManifoldOut[]> {
    const { device, buffers } = this;
    const bodies = new Float32Array(await readBuffer(device, buffers.bodies));
    const poses = new Float32Array(buffers.caps.bodies * 2 * POSE_WORDS);
    this.solids.forEach((s, i) => {
      poses.set([...s.pos, this.margin, ...(s.rot ?? [0, 0, 0, 1])], i * POSE_WORDS);
      bodies.set(this.last[i]!.pos, i * BODY_WORDS);
      bodies.set(this.last[i]!.rot, i * BODY_WORDS + 4);
    });
    device.queue.writeBuffer(buffers.poses, 0, poses);
    device.queue.writeBuffer(buffers.bodies, 0, bodies);
    this.last = this.solids.map((s) => ({ pos: s.pos, rot: s.rot ?? [0, 0, 0, 1] }));
    this.current = this.current === 0 ? 1 : 0;
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    this.narrowphase.encode(pass, this.current);
    pass.end();
    device.queue.submit([enc.finish()]);
    this.counters = new Uint32Array(await readBuffer(device, buffers.counters));
    const args = new Uint32Array(await readBuffer(device, buffers.indirect));
    const count = this.counters[CNT.MANIFOLDS]!;
    expect(Array.from(args.slice(IA.MANIFOLDS * 4, IA.MANIFOLDS * 4 + 4))).toEqual([Math.ceil(count / 64), 1, 1, count]);
    expect(deviceErrors).toEqual([]);
    return this.read(count);
  }

  /** Overwrites the contacts just produced, standing in for the solver. */
  async solve(edit: (contact: ContactOut, manifold: ManifoldOut, index: number) => Partial<Pick<ContactOut, 'lambda' | 'k' | 'stick'>>): Promise<void> {
    const list = await this.read(this.counters[CNT.MANIFOLDS]!);
    const buffer = this.buffers.manifolds[this.current];
    const words = new Float32Array(await readBuffer(this.device, buffer)), u = new Uint32Array(words.buffer);
    for (const m of list) {
      m.contacts.forEach((c, i) => {
        const at = m.slot * MANIFOLD_WORDS + MANIFOLD.contacts + i * CONTACT_WORDS;
        const next = { ...c, ...edit(c, m, i) };
        words[at + CONTACT.lambdaN] = next.lambda[0]; words[at + CONTACT.lambdaT] = next.lambda[1]; words[at + CONTACT.lambdaB] = next.lambda[2];
        words.set(next.k, at + CONTACT.kN);
        u[at + CONTACT.feature] = (next.feature | (next.stick ? 0x80000000 : 0)) >>> 0;
      });
    }
    this.device.queue.writeBuffer(buffer, 0, words);
  }

  private async read(count: number): Promise<ManifoldOut[]> {
    if (count === 0) return [];
    const bytes = await readBuffer(this.device, this.buffers.manifolds[this.current], 0, count * MANIFOLD_WORDS * 4);
    const f = new Float32Array(bytes), u = new Uint32Array(bytes);
    const slop = this.buffers.paramWords.f[PARAMS.contactSlop]!;
    const vec = (at: number): Vec3 => [f[at]!, f[at + 1]!, f[at + 2]!];
    return Array.from({ length: count }, (_, slot) => {
      const at = slot * MANIFOLD_WORDS;
      const bodyA = u[at + MANIFOLD.bodyA]!, bodyB = u[at + MANIFOLD.bodyB]!;
      return {
        slot, bodyA, bodyB, colliderA: u[at + MANIFOLD.colliderA]!, colliderB: u[at + MANIFOLD.colliderB]!, n: vec(at + MANIFOLD.n),
        friction: [f[at + MANIFOLD.friction]!, f[at + MANIFOLD.friction + 1]!], massScale: f[at + MANIFOLD.massScale]!,
        contacts: Array.from({ length: u[at + MANIFOLD.count]! }, (__, i) => {
          const c = at + MANIFOLD.contacts + i * CONTACT_WORDS;
          const rA = vec(c + CONTACT.rA), rB = vec(c + CONTACT.rB), feature = u[c + CONTACT.feature]!;
          return {
            rA, rB, pA: v3.add(rA, this.solids[bodyA]!.pos), pB: v3.add(rB, this.solids[bodyB]!.pos), c0: vec(c + CONTACT.c0),
            lambda: [f[c + CONTACT.lambdaN]!, f[c + CONTACT.lambdaT]!, f[c + CONTACT.lambdaB]!], k: vec(c + CONTACT.kN),
            feature: feature & 0x7fffffff, stick: feature >= 0x80000000, depth: f[c + CONTACT.c0]! + slop,
          };
        }),
      };
    });
  }

  destroy(): void { this.buffers.destroy(); }
}

/** One step of one pair. */
export async function touch(a: Solid, b: Solid, options: BenchOptions = {}): Promise<ManifoldOut | undefined> {
  const planar = b.shape.type === 'plane';
  const bench = await Bench.create([a, b], { pairs: planar ? [] : [[0, 1]], ...options });
  const [manifold, extra] = await bench.run();
  expect(extra).toBeUndefined();
  if (manifold) checkManifold(manifold, a, b);
  bench.destroy();
  return manifold;
}

/** World pose of a solid's collider. */
export function colliderPose(s: Solid): { pos: Vec3; rot: Quat } {
  const rot = s.rot ?? [0, 0, 0, 1];
  return { pos: v3.add(s.pos, quat.rotate(rot, s.localPos ?? [0, 0, 0])), rot: quat.mul(rot, s.localRot ?? [0, 0, 0, 1]) };
}

/** Signed distance from a world point to a solid's surface, negative inside. */
export function surfaceDistance(s: Solid, p: Vec3): number {
  const { pos, rot } = colliderPose(s);
  const q = quat.rotateInv(rot, v3.sub(p, pos));
  switch (s.shape.type) {
    case 'plane': return q[1];
    case 'cylinder': {
      const e = [Math.hypot(q[0], q[2]) - s.shape.radius, Math.abs(q[1]) - s.shape.halfLength];
      return Math.hypot(...e.map((x) => Math.max(x, 0))) + Math.min(0, Math.max(...e));
    }
    // Exact inside, and outside of everything but edges and corners.
    case 'hull': return Math.max(...hullOf(s.shape.points).faces.map((f) => v3.dot(f.normal, q) - f.offset));
    case 'sphere': return v3.length(q) - s.shape.radius;
    case 'capsule': {
      const y = Math.min(s.shape.halfLength, Math.max(-s.shape.halfLength, q[1]));
      return Math.hypot(q[0], q[1] - y, q[2]) - s.shape.radius;
    }
    case 'box': {
      const e = s.shape.half.map((h, i) => Math.abs(q[i]!) - h);
      return Math.hypot(...e.map((x) => Math.max(x, 0))) + Math.min(0, Math.max(...e));
    }
  }
}

/** What every fresh manifold must satisfy, whatever the shapes. `surface` = how far witness points may be off the surfaces. */
export function checkManifold(m: ManifoldOut, a: Solid, b: Solid, surface = 2e-4): void {
  expect(m.colliderA).toBeLessThan(m.colliderB);
  expect(v3.length(m.n)).toBeCloseTo(1, 5);
  expect(m.contacts.length).toBeGreaterThan(0);
  expect(m.contacts.length).toBeLessThanOrEqual(4);
  expect(new Set(m.contacts.map((c) => c.feature)).size).toBe(m.contacts.length);
  for (const c of m.contacts) {
    // C(x^t) = [n t b]^T (pA - pB): the arms and c0 must tell the same story, sign included.
    const apart = v3.sub(c.pA, c.pB);
    const [n, t, w] = basisOf(m.n);
    expect(Math.abs(v3.dot(apart, n) - c.depth)).toBeLessThan(1e-5);
    expect(Math.abs(v3.dot(apart, t) - c.c0[1])).toBeLessThan(1e-5);
    expect(Math.abs(v3.dot(apart, w) - c.c0[2])).toBeLessThan(1e-5);
    expect(Math.abs(surfaceDistance(a, c.pA))).toBeLessThan(surface);
    expect(Math.abs(surfaceDistance(b, c.pB))).toBeLessThan(surface);
  }
}

export { CNT, PLANE_BIT };
