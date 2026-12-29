import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { IA, PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import type { ManifoldSlot } from './adjacency.ts';
import { dispatchCounted, mostManifolds } from './dispatch.ts';
import { STIFFNESS_DEFINES as defines } from './numerics.ts';

/** The kernels for the kinds of links the scene has, each with their number. */
export function present(buffers: WorldBuffers, kernels: Readonly<Record<'joints' | 'springs' | 'tets', Kernel>>): (readonly [Kernel, number])[] {
  const { u } = buffers.paramWords;
  const all = [[kernels.joints, u[PARAMS.jointCount]!], [kernels.springs, u[PARAMS.springCount]!], [kernels.tets, u[PARAMS.tetCount]!]] as const;
  return all.filter(([, count]) => count > 0);
}

/** Runs them. This happens in every iteration, so nothing is allocated for it. */
export function dispatchLinks(pass: GPUComputePassEncoder, buffers: WorldBuffers, kernels: Readonly<Record<'joints' | 'springs' | 'tets', Kernel>>): void {
  const { u } = buffers.paramWords;
  const run = (links: Kernel, count: number): void => {
    if (count === 0) return;
    pass.setPipeline(links.pipeline);
    pass.dispatchWorkgroups(Math.ceil(count / 64));
  };
  run(kernels.joints, u[PARAMS.jointCount]!);
  run(kernels.springs, u[PARAMS.springCount]!);
  run(kernels.tets, u[PARAMS.tetCount]!);
}

/** Algorithm 1, lines 3-6: inertial target, initial guess, warm start of every multiplier and stiffness, C*(x^t). */
export class InitPass {
  private constructor(
    private readonly buffers: WorldBuffers,
    private readonly kernels: Record<'bodies' | 'contacts' | 'joints' | 'springs' | 'tets', Kernel>,
    private readonly bodyGroup: GPUBindGroup,
    private readonly contactGroups: readonly [GPUBindGroup, GPUBindGroup],
    private readonly linkGroup: GPUBindGroup,
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers): InitPass {
    const bodyLayout = computeLayout(device, 'init', ['uniform', 'rw', 'rw', 'read']);
    const contactLayout = computeLayout(device, 'init.contacts', ['uniform', 'read', 'rw']);
    const linkLayout = computeLayout(device, 'init.links', ['uniform', 'read', 'rw', 'rw', 'rw']);
    const link = (entryPoint: string): Kernel =>
      kernel(device, { label: `init.${entryPoint}`, code: wgsl('init_links'), entryPoint, layouts: [linkLayout], defines });
    const contactGroup = (slot: ManifoldSlot): GPUBindGroup =>
      bind(device, contactLayout, [buffers.params, buffers.counters, buffers.manifolds[slot]], 'init.contacts');
    return new InitPass(
      buffers,
      {
        bodies: kernel(device, { label: 'init.bodies', code: wgsl('init'), layouts: [bodyLayout], defines }),
        contacts: kernel(device, { label: 'init.contacts', code: wgsl('init_contacts'), layouts: [contactLayout], defines }),
        joints: link('initJoints'), springs: link('initSprings'), tets: link('initTets'),
      },
      bind(device, bodyLayout, [buffers.params, buffers.poses, buffers.bodies, buffers.velocities], 'init'),
      [contactGroup(0), contactGroup(1)],
      bind(device, linkLayout, [buffers.params, buffers.bodies, buffers.joints, buffers.springs, buffers.tets], 'init.links'),
    );
  }

  needs(): Kernel[] { return [this.kernels.bodies, this.kernels.contacts, ...present(this.buffers, this.kernels).map(([links]) => links)]; }

  link(kind: 'joints' | 'springs'): Kernel { return this.kernels[kind]; }

  encode(pass: GPUComputePassEncoder, slot: ManifoldSlot): void {
    const u = this.buffers.paramWords.u;
    pass.setPipeline(this.kernels.bodies.pipeline);
    pass.setBindGroup(0, this.bodyGroup);
    pass.dispatchWorkgroups(Math.ceil(u[PARAMS.bodyCount]! / 64));
    pass.setPipeline(this.kernels.contacts.pipeline);
    pass.setBindGroup(0, this.contactGroups[slot]);
    dispatchCounted(pass, this.buffers, IA.MANIFOLDS, mostManifolds(this.buffers));
    pass.setBindGroup(0, this.linkGroup);
    dispatchLinks(pass, this.buffers, this.kernels);
  }
}
