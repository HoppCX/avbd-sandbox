import type { Vec3 } from '../../scene/types.ts';
import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, createKernel } from '../kernel.ts';
import { PARAMS, Words } from '../layout.ts';
import { wgsl } from '../shader.ts';

type Entry = 'cutJoints' | 'cutSprings' | 'reapJoints' | 'reapSprings' | 'attachJoint' | 'attachSpring';

/** Cuts, clears and fits joints and springs. Every method submits its own command buffer and takes effect before the next step. */
export class LinkEditor {
  private constructor(
    private readonly device: GPUDevice, private readonly buffers: WorldBuffers, private readonly kernels: Record<Entry, GPUComputePipeline>,
    private readonly edit: GPUBuffer, private readonly group: GPUBindGroup,
  ) {}

  static async create(device: GPUDevice, buffers: WorldBuffers): Promise<LinkEditor> {
    const layout = computeLayout(device, 'links', ['uniform', 'uniform', 'read', 'read', 'rw', 'rw']);
    const kernel = (entryPoint: Entry): Promise<GPUComputePipeline> =>
      createKernel(device, { label: `links.${entryPoint}`, code: wgsl('link_edit'), entryPoint, layouts: [layout] });
    const [cutJoints, cutSprings, reapJoints, reapSprings, attachJoint, attachSpring] = await Promise.all([
      kernel('cutJoints'), kernel('cutSprings'), kernel('reapJoints'), kernel('reapSprings'), kernel('attachJoint'), kernel('attachSpring'),
    ]);
    const edit = device.createBuffer({ label: 'links.edit', size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const b = buffers;
    const group = bind(device, layout, [b.params, edit, b.poses, b.bodies, b.joints, b.springs], 'links');
    return new LinkEditor(device, buffers, { cutJoints, cutSprings, reapJoints, reapSprings, attachJoint, attachSpring }, edit, group);
  }

  /** Breaks everything whose visible span crosses the triangle. */
  cut(a: Vec3, b: Vec3, c: Vec3): void {
    const words = new Float32Array(12);
    words.set(a, 0); words.set(b, 4); words.set(c, 8);
    this.device.queue.writeBuffer(this.edit, 0, words);
    this.sweep('cutJoints', 'cutSprings');
  }

  /** Breaks everything attached to a body marked BF.DEAD. */
  reap(): void { this.sweep('reapJoints', 'reapSprings'); }

  /** Completes a joint that has just been written with bodyA, bodyB and rB. */
  attachJoint(index: number): void { this.attach('attachJoint', index); }

  /** Sets the rest length of a spring that has just been written to its present length. */
  attachSpring(index: number): void { this.attach('attachSpring', index); }

  destroy(): void { this.edit.destroy(); }

  private sweep(joints: Entry, springs: Entry): void {
    const u = this.buffers.paramWords.u;
    this.run([[joints, Math.ceil(u[PARAMS.jointCount]! / 64)], [springs, Math.ceil(u[PARAMS.springCount]! / 64)]]);
  }

  private attach(entry: Entry, index: number): void {
    const words = new Words(12);
    words.u[3] = index;
    this.device.queue.writeBuffer(this.edit, 0, words.f);
    this.run([[entry, 1]]);
  }

  private run(jobs: readonly (readonly [Entry, number])[]): void {
    const enc = this.device.createCommandEncoder({ label: 'links' });
    const pass = enc.beginComputePass({ label: 'links' });
    pass.setBindGroup(0, this.group);
    for (const [entry, groups] of jobs) {
      if (groups === 0) continue;
      pass.setPipeline(this.kernels[entry]);
      pass.dispatchWorkgroups(groups);
    }
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }
}
