// Runs the solver on its own: scenes without collision detection, contacts supplied by the test.
import { compiled } from '../../src/gpu/compile.ts';
import { planCapacities, WorldBuffers } from '../../src/gpu/buffers.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import {
  BODY_WORDS, CNT, CONTACT, CONTACT_WORDS, IA, JOINT, JOINT_WORDS, MANIFOLD, MANIFOLD_WORDS, PARAMS, POSE_WORDS, SPRING, SPRING_WORDS, VELOCITY_WORDS,
  Words, packParams,
} from '../../src/gpu/layout.ts';
import { Scan } from '../../src/gpu/passes/scan.ts';
import { Solver, type ManifoldSlot } from '../../src/gpu/passes/solver.ts';
import type { BendDesc, BodyDesc, JointDesc, Quat, SceneDesc, SurfaceDesc, SolverParams, SpringDesc, TetDesc, Vec3 } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import { testDevice } from './helpers.ts';

export const IDENTITY: Quat = [0, 0, 0, 1];

export function boxInertia(mass: number, half: Vec3): Vec3 {
  const [x, y, z] = half.map((h) => h * h) as Vec3;
  return [(mass / 3) * (y + z), (mass / 3) * (x + z), (mass / 3) * (x + y)];
}

export function body(over: Partial<BodyDesc> = {}): BodyDesc {
  const mass = over.mass ?? 1;
  return {
    pos: [0, 0, 0], rot: IDENTITY, linVel: [0, 0, 0], angVel: [0, 0, 0], motion: 'dynamic', mass,
    inertia: boxInertia(mass, [0.25, 0.25, 0.25]), gravityScale: 1, ...over,
  };
}
export const particle = (pos: Vec3, mass = 1): BodyDesc => body({ pos, mass, inertia: [0, 0, 0] });
export const fixed = (pos: Vec3 = [0, 0, 0]): BodyDesc => body({ pos, motion: 'static' });

export function joint(bodyA: number, bodyB: number, over: Partial<JointDesc> = {}): JointDesc {
  return {
    bodyA, bodyB, anchorA: [0, 0, 0], anchorB: [0, 0, 0], frameA: IDENTITY, frameB: IDENTITY, linear: [true, true, true],
    angular: { type: 'free' }, linearStiffness: Infinity, angularStiffness: Infinity, breakForce: Infinity, breakTorque: Infinity,
    collide: false, ...over,
  };
}
export function spring(bodyA: number, bodyB: number, over: Partial<SpringDesc> = {}): SpringDesc {
  return {
    bodyA, bodyB, anchorA: [0, 0, 0], anchorB: [0, 0, 0], rest: 1, mode: 'spring', stiffness: 100, damping: 0, breakForce: Infinity,
    radius: 0, material: 0, ...over,
  };
}

export interface RigScene { bodies: BodyDesc[]; joints?: JointDesc[]; springs?: SpringDesc[]; tets?: TetDesc[]; bends?: BendDesc[]; surfaces?: SurfaceDesc[]; params?: Partial<SolverParams> }

export interface ContactInput { rA: Vec3; rB: Vec3; c0: Vec3 }
export interface ManifoldInput { bodyA: number; bodyB: number; n: Vec3; friction: [number, number]; contacts: ContactInput[] }

/** State copied back from the GPU. */
export class Snapshot {
  constructor(
    readonly pose: Float32Array, readonly velocity: Float32Array, readonly joint: Words, readonly spring: Words, readonly manifold: Words,
    readonly info: Float32Array,
  ) {}
  pos(i: number): Vec3 { return [...this.pose.subarray(i * POSE_WORDS, i * POSE_WORDS + 3)] as Vec3; }
  rot(i: number): Quat { return [...this.pose.subarray(i * POSE_WORDS + 4, i * POSE_WORDS + 8)] as Quat; }
  lin(i: number): Vec3 { return [...this.velocity.subarray(i * VELOCITY_WORDS, i * VELOCITY_WORDS + 3)] as Vec3; }
  ang(i: number): Vec3 { return [...this.velocity.subarray(i * VELOCITY_WORDS + 4, i * VELOCITY_WORDS + 7)] as Vec3; }
  jointF(i: number, field: keyof typeof JOINT, component = 0): number { return this.joint.f[i * JOINT_WORDS + JOINT[field] + component]!; }
  jointFlags(i: number): number { return this.joint.u[i * JOINT_WORDS + JOINT.flags]!; }
  springF(i: number, field: keyof typeof SPRING): number { return this.spring.f[i * SPRING_WORDS + SPRING[field]]!; }
  springFlags(i: number): number { return this.spring.u[i * SPRING_WORDS + SPRING.flags]!; }
  contactF(m: number, c: number, field: keyof typeof CONTACT): number {
    return this.manifold.f[m * MANIFOLD_WORDS + MANIFOLD.contacts + c * CONTACT_WORDS + CONTACT[field]]!;
  }
  sticking(m: number, c: number): boolean {
    return this.manifold.u[m * MANIFOLD_WORDS + MANIFOLD.contacts + c * CONTACT_WORDS + CONTACT.feature]! >>> 31 === 1;
  }
}

const asWords = (bytes: ArrayBuffer): Words => {
  const w = new Words(bytes.byteLength / 4);
  w.u.set(new Uint32Array(bytes));
  return w;
};

export class Rig {
  readonly params: SolverParams;
  private slot: ManifoldSlot = 0;
  private constructor(readonly device: GPUDevice, readonly buffers: WorldBuffers, readonly solver: Solver, params: SolverParams) { this.params = params; }

  static async create(input: RigScene): Promise<Rig> {
    const device = await testDevice();
    const params = { ...DEFAULT_PARAMS, angularDamping: 0, ...input.params };
    const scene: SceneDesc = {
      bodies: input.bodies, colliders: [], visuals: [], materials: [], joints: input.joints ?? [], springs: input.springs ?? [], tets: input.tets ?? [],
      surfaces: input.surfaces ?? [], camera: { target: [0, 0, 0], distance: 5, yaw: 0, pitch: 0 }, params: {}, spawnHeadroom: 8, ...(input.bends && { bends: input.bends }),
    };
    // Contacts come from the test, not from colliders, so the capacity cannot be derived from the scene.
    const caps = { ...planCapacities(scene, device.limits.maxStorageBufferBindingSize), manifolds: 2048 };
    const buffers = new WorldBuffers(device, scene, caps, params);
    buffers.paramWords.u[PARAMS.colliderCount] = 2048; // the solver expects no more contacts than the colliders can have
    const solver = Solver.create(device, buffers, Scan.create(device));
    await compiled(device);
    return new Rig(device, buffers, solver, params);
  }

  setParams(patch: Partial<SolverParams>): void {
    Object.assign(this.params, patch);
    packParams(this.buffers.paramWords, this.params);
    this.buffers.uploadParams();
  }

  setLimit(colorLimit: number): void {
    this.buffers.paramWords.u[PARAMS.colorLimit] = colorLimit;
    this.buffers.uploadParams();
  }

  /** Replaces the contacts of the next step. Multipliers and stiffnesses of `previous` are carried over index by index. */
  setManifolds(list: readonly ManifoldInput[], previous?: Snapshot): void {
    const { device, buffers, params } = this;
    const w = new Words(Math.max(1, list.length) * MANIFOLD_WORDS);
    const invMass = (i: number): number => { const b = buffers.scene.bodies[i]!; return b.motion === 'dynamic' ? 1 / b.mass : 0; };
    const h = params.dt / params.substeps;
    list.forEach((m, i) => {
      const at = i * MANIFOLD_WORDS;
      w.u.set([m.bodyA, m.bodyB, i, i + 1], at);
      w.f.set(m.n, at + MANIFOLD.n);
      w.u[at + MANIFOLD.count] = m.contacts.length;
      w.f.set(m.friction, at + MANIFOLD.friction);
      w.f[at + MANIFOLD.massScale] = 1 / (invMass(m.bodyA) + invMass(m.bodyB)) / (h * h);
      m.contacts.forEach((c, k) => {
        const o = at + MANIFOLD.contacts + k * CONTACT_WORDS;
        w.f.set(c.rA, o + CONTACT.rA);
        w.f.set(c.rB, o + CONTACT.rB);
        w.f.set(c.c0, o + CONTACT.c0);
        w.u[o + CONTACT.feature] = 0x80000000;
        if (!previous) return;
        for (const field of ['lambdaN', 'lambdaT', 'lambdaB', 'kN', 'kT', 'kB'] as const) w.f[o + CONTACT[field]] = previous.contactF(i, k, field);
        w.u[o + CONTACT.feature] = previous.sticking(i, k) ? 0x80000000 : 0;
      });
    });
    device.queue.writeBuffer(buffers.manifolds[this.slot], 0, w.u);
    device.queue.writeBuffer(buffers.counters, CNT.MANIFOLDS * 4, new Uint32Array([list.length]));
    device.queue.writeBuffer(buffers.indirect, IA.MANIFOLDS * 16, new Uint32Array([Math.ceil(list.length / 64), 1, 1, list.length]));
  }

  step(ticks = 1): void {
    const { solver, params } = this;
    for (let done = 0; done < ticks * params.substeps;) {
      const enc = this.device.createCommandEncoder();
      // Many steps per submit is much faster; the first one is separate because the colouring starts from nothing.
      for (let k = 0; k < 30 && done < ticks * params.substeps; k++, done++) {
        const pass = enc.beginComputePass();
        solver.encodeAdjacency(pass, this.slot);
        solver.encodeColoring(pass, this.slot);
        solver.encodeInit(pass, this.slot);
        solver.encodeIterations(pass, this.slot, params.iterations);
        solver.encodeFinish(pass, this.slot);
        pass.end();
      }
      this.device.queue.submit([enc.finish()]);
    }
  }

  async read(): Promise<Snapshot> {
    const b = this.buffers;
    const [pose, velocity, joints, springs, manifold, info] = await Promise.all([
      readBuffer(this.device, b.poses, 0, b.caps.bodies * POSE_WORDS * 4), readBuffer(this.device, b.velocities), readBuffer(this.device, b.joints),
      readBuffer(this.device, b.springs), readBuffer(this.device, b.manifolds[this.slot], 0, 256 * MANIFOLD_WORDS * 4), readBuffer(this.device, this.solver.bodyInfo),
    ]);
    return new Snapshot(new Float32Array(pose), new Float32Array(velocity), asWords(joints), asWords(springs), asWords(manifold), new Float32Array(info));
  }

  async readBodies(): Promise<Words> { return asWords(await readBuffer(this.device, this.buffers.bodies, 0, this.buffers.scene.bodies.length * BODY_WORDS * 4)); }

  destroy(): void {
    this.solver.destroy();
    this.buffers.destroy();
  }
}
