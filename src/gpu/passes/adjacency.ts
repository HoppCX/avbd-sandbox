import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { IA, PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import { dispatchCounted, mostManifolds } from './dispatch.ts';
import type { Scan, ScanJob } from './scan.ts';

/** Which of the two manifold buffers the narrowphase filled this substep. */
export type ManifoldSlot = 0 | 1;

/** CSR lists of contact manifolds per dynamic body, rebuilt every substep. */
export class AdjacencyPass {
  private constructor(
    private readonly buffers: WorldBuffers,
    private readonly kernels: Record<'clear' | 'count' | 'fill', Kernel>,
    private readonly groups: readonly [GPUBindGroup, GPUBindGroup],
    private readonly cursor: GPUBuffer,
    private readonly scan: ScanJob,
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers, scan: Scan): AdjacencyPass {
    const layout = computeLayout(device, 'adjacency', ['uniform', 'rw', 'rw', 'read', 'read', 'read']);
    const make = (entryPoint: string): Kernel =>
      kernel(device, { label: `adjacency.${entryPoint}`, code: wgsl('adjacency'), entryPoint, layouts: [layout], defines: buffers.meshDefines });
    const kernels = { clear: make('clear'), count: make('count'), fill: make('fill') };
    const cursor = device.createBuffer({ label: 'adjacency.cursor', size: Math.max(16, buffers.caps.bodies * 4), usage: GPUBufferUsage.STORAGE });
    const group = (slot: ManifoldSlot): GPUBindGroup => bind(device, layout, [
      buffers.params, buffers.adjacency, cursor, buffers.bodies, buffers.counters, buffers.manifolds[slot],
    ], 'adjacency');
    const job = scan.job({
      buffer: buffers.adjacency, offset: buffers.paramWords.u[PARAMS.adjContactOffsets]!, capacity: buffers.caps.bodies + 1,
    });
    return new AdjacencyPass(buffers, kernels, [group(0), group(1)], cursor, job);
  }

  needs(): Kernel[] { return Object.values(this.kernels); }

  encode(pass: GPUComputePassEncoder, slot: ManifoldSlot): void {
    const words = this.buffers.paramWords.u[PARAMS.bodyCount]! + 1;
    pass.setBindGroup(0, this.groups[slot]);
    pass.setPipeline(this.kernels.clear.pipeline);
    pass.dispatchWorkgroups(Math.ceil(words / 256));
    pass.setPipeline(this.kernels.count.pipeline);
    dispatchCounted(pass, this.buffers, IA.MANIFOLDS, mostManifolds(this.buffers));
    this.scan.encode(pass, words);
    pass.setBindGroup(0, this.groups[slot]);
    pass.setPipeline(this.kernels.fill.pipeline);
    dispatchCounted(pass, this.buffers, IA.MANIFOLDS, mostManifolds(this.buffers));
  }

  destroy(): void {
    this.cursor.destroy();
    this.scan.destroy();
  }
}
