import type { Quat, Vec3 } from '../../scene/types.ts';
import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, readBuffer, type Kernel } from '../kernel.ts';
import { JF, JOINT, JOINT_WORDS, PARAMS, SF, SPRING, SPRING_WORDS, Words } from '../layout.ts';
import { wgsl } from '../shader.ts';
import { STIFFNESS_DEFINES as defines } from './numerics.ts';

const ENTRIES = ['cutJoints', 'cutSprings', 'reapJoints', 'reapSprings', 'attachJoint', 'attachSpring', 'untieJoint', 'weighJoints', 'weighSprings', 'settleExclusions'] as const;
type Entry = (typeof ENTRIES)[number];

/** Cuts, clears, fits and weighs joints and springs. Every method needs all kernels, submits its own command buffer and takes effect before the next step. */
export class LinkEditor {
  private destroyed = false;

  private constructor(
    private readonly device: GPUDevice, private readonly buffers: WorldBuffers, private readonly kernels: Record<Entry, Kernel>,
    private readonly edit: GPUBuffer, private readonly masses: GPUBuffer, private readonly group: GPUBindGroup,
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers): LinkEditor {
    const layout = computeLayout(device, 'links', ['uniform', 'uniform', 'read', 'read', 'rw', 'rw', 'read', 'rw', 'rw']);
    const kernels = Object.fromEntries(ENTRIES.map((entryPoint) =>
      [entryPoint, kernel(device, { label: `links.${entryPoint}`, code: wgsl('link_edit'), entryPoint, layouts: [layout], defines })])) as Record<Entry, Kernel>;
    const edit = device.createBuffer({ label: 'links.edit', size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const b = buffers;
    const masses = device.createBuffer({ label: 'links.masses', size: (b.caps.joints + b.caps.springs) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const group = bind(device, layout, [b.params, edit, b.poses, b.bodies, b.joints, b.springs, masses, b.adjacency, b.breaks], 'links');
    return new LinkEditor(device, buffers, kernels, edit, masses, group);
  }

  needs(): Kernel[] { return Object.values(this.kernels); }

  /** Breaks everything whose visible span crosses the triangle. */
  cut(a: Vec3, b: Vec3, c: Vec3): void {
    const words = new Float32Array(12);
    words.set(a, 0); words.set(b, 4); words.set(c, 8);
    this.device.queue.writeBuffer(this.edit, 0, words);
    this.sweep('cutJoints', 'cutSprings');
  }

  /** Breaks everything attached to a body marked BF.DEAD. */
  reap(): void { this.sweep('reapJoints', 'reapSprings'); }

  /** Completes a joint that has just been written with bodyA, bodyB and rB. `frame`: the axes of the joint in the world. */
  attachJoint(index: number, frame: Quat): void { this.attach('attachJoint', index, frame); }

  /** Sets the rest length of a spring that has just been written to its present length. */
  attachSpring(index: number): void { this.attach('attachSpring', index); }

  /** Call after WorldBuffers.uploadStaticAdjacency: strikes the pairs whose joint is broken out of the exclusion lists. */
  settleExclusions(): void { this.run([['settleExclusions', Math.ceil(this.buffers.paramWords.u[PARAMS.jointCount]! / 64)]]); }

  /** Breaks one joint. It cannot be cut twice. */
  untie(index: number): void { this.attach('untieJoint', index); }

  /** Tells every link the mass that hangs on it: joints, then springs. */
  weigh(masses: ArrayLike<number>): void {
    if (this.destroyed || masses.length === 0) return;
    this.device.queue.writeBuffer(this.masses, 0, Float32Array.from(masses));
    this.sweep('weighJoints', 'weighSprings');
  }

  /** Indices of the links that are broken by now, or null when the answer does not arrive. */
  async readBroken(jointCount: number, springCount: number): Promise<{ joints: number[]; springs: number[] } | null> {
    if (this.destroyed) return null;
    const list = async (from: GPUBuffer, count: number, words: number, flags: number, bit: number): Promise<number[]> => {
      if (count === 0) return [];
      const u = new Uint32Array(await readBuffer(this.device, from, 0, count * words * 4));
      return Array.from({ length: count }, (_, i) => i).filter((i) => (u[i * words + flags]! & bit) !== 0);
    };
    try {
      const { joints, springs } = this.buffers;
      const [a, b] = await Promise.all([
        list(joints, jointCount, JOINT_WORDS, JOINT.flags, JF.BROKEN), list(springs, springCount, SPRING_WORDS, SPRING.flags, SF.BROKEN),
      ]);
      return this.destroyed ? null : { joints: a, springs: b };
    } catch {
      return null; // destroyed, or the device was lost
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.edit.destroy();
    this.masses.destroy();
  }

  private sweep(joints: Entry, springs: Entry): void {
    const u = this.buffers.paramWords.u;
    this.run([[joints, Math.ceil(u[PARAMS.jointCount]! / 64)], [springs, Math.ceil(u[PARAMS.springCount]! / 64)]]);
  }

  private attach(entry: Entry, index: number, frame: Quat = [0, 0, 0, 1]): void {
    const words = new Words(12);
    words.u[3] = index;
    words.f.set(frame, 4);
    this.device.queue.writeBuffer(this.edit, 0, words.f);
    this.run([[entry, 1]]);
  }

  private run(jobs: readonly (readonly [Entry, number])[]): void {
    const enc = this.device.createCommandEncoder({ label: 'links' });
    const pass = enc.beginComputePass({ label: 'links' });
    pass.setBindGroup(0, this.group);
    for (const [entry, groups] of jobs) {
      if (groups === 0) continue;
      pass.setPipeline(this.kernels[entry].pipeline);
      pass.dispatchWorkgroups(groups);
    }
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }
}
