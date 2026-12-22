import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, createKernel } from '../kernel.ts';
import { IA, PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import type { ManifoldSlot } from './adjacency.ts';
import { dispatchCounted, mostManifolds } from './dispatch.ts';
import { STIFFNESS_DEFINES as defines } from './numerics.ts';

/** Algorithm 1, lines 3-6: inertial target, initial guess, warm start of every multiplier and stiffness, C*(x^t). */
export class InitPass {
  private constructor(
    private readonly buffers: WorldBuffers,
    private readonly kernels: Record<'bodies' | 'contacts' | 'joints' | 'springs' | 'tets', GPUComputePipeline>,
    private readonly bodyGroup: GPUBindGroup,
    private readonly contactGroups: readonly [GPUBindGroup, GPUBindGroup],
    private readonly linkGroup: GPUBindGroup,
  ) {}

  static async create(device: GPUDevice, buffers: WorldBuffers): Promise<InitPass> {
    const bodyLayout = computeLayout(device, 'init', ['uniform', 'rw', 'rw', 'read']);
    const contactLayout = computeLayout(device, 'init.contacts', ['uniform', 'read', 'rw']);
    const linkLayout = computeLayout(device, 'init.links', ['uniform', 'read', 'rw', 'rw', 'rw']);
    const link = (entryPoint: string): Promise<GPUComputePipeline> =>
      createKernel(device, { label: `init.${entryPoint}`, code: wgsl('init_links'), entryPoint, layouts: [linkLayout], defines });
    const [bodies, contacts, joints, springs, tets] = await Promise.all([
      createKernel(device, { label: 'init.bodies', code: wgsl('init'), layouts: [bodyLayout] }),
      createKernel(device, { label: 'init.contacts', code: wgsl('init_contacts'), layouts: [contactLayout], defines }),
      link('initJoints'), link('initSprings'), link('initTets'),
    ]);
    const contactGroup = (slot: ManifoldSlot): GPUBindGroup =>
      bind(device, contactLayout, [buffers.params, buffers.counters, buffers.manifolds[slot]], 'init.contacts');
    return new InitPass(
      buffers,
      { bodies, contacts, joints, springs, tets },
      bind(device, bodyLayout, [buffers.params, buffers.poses, buffers.bodies, buffers.velocities], 'init'),
      [contactGroup(0), contactGroup(1)],
      bind(device, linkLayout, [buffers.params, buffers.bodies, buffers.joints, buffers.springs, buffers.tets], 'init.links'),
    );
  }

  encode(pass: GPUComputePassEncoder, slot: ManifoldSlot): void {
    const u = this.buffers.paramWords.u;
    pass.setPipeline(this.kernels.bodies);
    pass.setBindGroup(0, this.bodyGroup);
    pass.dispatchWorkgroups(Math.ceil(u[PARAMS.bodyCount]! / 64));
    pass.setPipeline(this.kernels.contacts);
    pass.setBindGroup(0, this.contactGroups[slot]);
    dispatchCounted(pass, this.buffers, IA.MANIFOLDS, mostManifolds(this.buffers));
    pass.setBindGroup(0, this.linkGroup);
    for (const [kernel, count] of [
      [this.kernels.joints, u[PARAMS.jointCount]!], [this.kernels.springs, u[PARAMS.springCount]!], [this.kernels.tets, u[PARAMS.tetCount]!],
    ] as const) {
      if (count === 0) continue;
      pass.setPipeline(kernel);
      pass.dispatchWorkgroups(Math.ceil(count / 64));
    }
  }
}
