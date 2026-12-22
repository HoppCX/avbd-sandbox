import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, createKernel } from '../kernel.ts';
import { PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import type { ManifoldSlot } from './adjacency.ts';

/** Algorithm 1, line 37, and the per-body display values. */
export class FinishPass {
  private constructor(
    private readonly buffers: WorldBuffers,
    private readonly velocities: GPUComputePipeline,
    private readonly info: GPUComputePipeline,
    private readonly velocityGroup: GPUBindGroup,
    private readonly infoGroups: readonly [GPUBindGroup, GPUBindGroup],
    /** vec4f per body, see RenderWorld.bodyInfo. */
    readonly bodyInfo: GPUBuffer,
  ) {}

  static async create(device: GPUDevice, buffers: WorldBuffers): Promise<FinishPass> {
    const velocityLayout = computeLayout(device, 'finish', ['uniform', 'read', 'read', 'rw']);
    const infoLayout = computeLayout(device, 'finish.info', ['uniform', 'rw', 'read', 'read', 'read', 'read', 'read', 'read', 'read']);
    const [velocities, info] = await Promise.all([
      createKernel(device, { label: 'finish', code: wgsl('finish'), layouts: [velocityLayout] }),
      createKernel(device, { label: 'finish.info', code: wgsl('finish_info'), layouts: [infoLayout] }),
    ]);
    const bodyInfo = device.createBuffer({
      label: 'bodyInfo', size: buffers.caps.bodies * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const infoGroup = (slot: ManifoldSlot): GPUBindGroup => bind(device, infoLayout, [
      buffers.params, bodyInfo, buffers.bodies, buffers.velocities, buffers.adjacency, buffers.colors, buffers.manifolds[slot],
      buffers.joints, buffers.springs,
    ], 'finish.info');
    return new FinishPass(
      buffers, velocities, info,
      bind(device, velocityLayout, [buffers.params, buffers.poses, buffers.bodies, buffers.velocities], 'finish'),
      [infoGroup(0), infoGroup(1)],
      bodyInfo,
    );
  }

  encodeVelocities(pass: GPUComputePassEncoder): void {
    pass.setPipeline(this.velocities);
    pass.setBindGroup(0, this.velocityGroup);
    pass.dispatchWorkgroups(this.groupCount());
  }

  encodeInfo(pass: GPUComputePassEncoder, slot: ManifoldSlot): void {
    pass.setPipeline(this.info);
    pass.setBindGroup(0, this.infoGroups[slot]);
    pass.dispatchWorkgroups(this.groupCount());
  }

  private groupCount(): number { return Math.ceil(this.buffers.paramWords.u[PARAMS.bodyCount]! / 64); }

  destroy(): void { this.bodyInfo.destroy(); }
}
