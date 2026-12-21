import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, createKernel } from '../kernel.ts';
import { IA, PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import type { Scan, ScanJob } from './scan.ts';

/** Which of the two manifold buffers the narrowphase filled this substep. */
export type ManifoldSlot = 0 | 1;

/** Offset of an indirect argument slot in bytes. */
export const argOffset = (slot: number): number => slot * 16;

/** CSR lists of contact manifolds per dynamic body, rebuilt every substep. */
export class AdjacencyPass {
  private constructor(
    private readonly buffers: WorldBuffers,
    private readonly kernels: { clear: GPUComputePipeline; count: GPUComputePipeline; fill: GPUComputePipeline },
    private readonly groups: readonly [GPUBindGroup, GPUBindGroup],
    private readonly cursor: GPUBuffer,
    private readonly scan: ScanJob,
  ) {}

  static async create(device: GPUDevice, buffers: WorldBuffers, scan: Scan): Promise<AdjacencyPass> {
    const layout = computeLayout(device, 'adjacency', ['uniform', 'rw', 'rw', 'read', 'read', 'read']);
    const kernel = (entryPoint: string): Promise<GPUComputePipeline> =>
      createKernel(device, { label: `adjacency.${entryPoint}`, code: wgsl('adjacency'), entryPoint, layouts: [layout] });
    const [clear, count, fill] = await Promise.all([kernel('clear'), kernel('count'), kernel('fill')]);
    const cursor = device.createBuffer({ label: 'adjacency.cursor', size: Math.max(16, buffers.caps.bodies * 4), usage: GPUBufferUsage.STORAGE });
    const group = (slot: ManifoldSlot): GPUBindGroup => bind(device, layout, [
      buffers.params, buffers.adjacency, cursor, buffers.bodies, buffers.counters, buffers.manifolds[slot],
    ], 'adjacency');
    const job = scan.job({
      buffer: buffers.adjacency, offset: buffers.paramWords.u[PARAMS.adjContactOffsets]!, capacity: buffers.caps.bodies + 1,
    });
    return new AdjacencyPass(buffers, { clear, count, fill }, [group(0), group(1)], cursor, job);
  }

  encode(pass: GPUComputePassEncoder, slot: ManifoldSlot): void {
    const words = this.buffers.paramWords.u[PARAMS.bodyCount]! + 1;
    pass.setBindGroup(0, this.groups[slot]);
    pass.setPipeline(this.kernels.clear);
    pass.dispatchWorkgroups(Math.ceil(words / 256));
    pass.setPipeline(this.kernels.count);
    pass.dispatchWorkgroupsIndirect(this.buffers.indirect, argOffset(IA.MANIFOLDS));
    this.scan.encode(pass, words);
    pass.setBindGroup(0, this.groups[slot]);
    pass.setPipeline(this.kernels.fill);
    pass.dispatchWorkgroupsIndirect(this.buffers.indirect, argOffset(IA.MANIFOLDS));
  }

  destroy(): void {
    this.cursor.destroy();
    this.scan.destroy();
  }
}
