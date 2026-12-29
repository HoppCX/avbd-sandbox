import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import type { ManifoldSlot } from './adjacency.ts';

const SLOT = 256;
/** Repair rounds per substep once a colouring exists, and for the very first one. Always even, so the result ends in half 0. */
const ROUNDS = 4;
const FIRST_ROUNDS = 24;

/** Incremental greedy colouring, then the bodies sorted by colour, with one indirect dispatch per colour. */
export class ColoringPass {
  private started = false;

  private constructor(
    private readonly buffers: WorldBuffers,
    private readonly kernels: Record<'begin' | 'repair' | 'classify' | 'ranges' | 'group', Kernel>,
    private readonly graph: readonly [GPUBindGroup, GPUBindGroup],
    private readonly sort: GPUBindGroup,
    private readonly rounds: GPUBuffer,
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers): ColoringPass {
    const graphLayout = computeLayout(device, 'coloring', [
      'uniform', 'uniform-dynamic', 'rw', 'read', 'read', 'read', 'read', 'read', 'read', 'rw',
    ]);
    const sortLayout = computeLayout(device, 'coloring.group', ['uniform', 'rw', 'read', 'rw', 'rw']);
    const make = (module: string, entryPoint: string, layout: GPUBindGroupLayout): Kernel =>
      kernel(device, { label: `${module}.${entryPoint}`, code: wgsl(module), entryPoint, layouts: [layout], defines: module === 'coloring' ? buffers.meshDefines : {} });
    const kernels = {
      begin: make('coloring', 'begin', graphLayout), repair: make('coloring', 'repair', graphLayout), classify: make('coloring', 'classify', graphLayout),
      ranges: make('coloring_group', 'ranges', sortLayout), group: make('coloring_group', 'group', sortLayout),
    };
    // Three kinds of round { half to read, tidy }: the opening one also closes gaps.
    const rounds = device.createBuffer({ label: 'coloring.rounds', size: 3 * SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const words = new Uint32Array((3 * SLOT) / 4);
    words.set([0, 0], 0);
    words.set([1, 0], SLOT / 4);
    words.set([0, 1], (2 * SLOT) / 4);
    device.queue.writeBuffer(rounds, 0, words);
    const graph = (slot: ManifoldSlot): GPUBindGroup => bind(device, graphLayout, [
      buffers.params, { buffer: rounds, size: 16 }, buffers.colors, buffers.bodies, buffers.adjacency, buffers.manifolds[slot],
      buffers.joints, buffers.springs, buffers.tets, buffers.order,
    ], 'coloring');
    const sort = bind(device, sortLayout, [buffers.params, buffers.order, buffers.colors, buffers.counters, buffers.indirect], 'coloring.group');
    return new ColoringPass(buffers, kernels, [graph(0), graph(1)], sort, rounds);
  }

  needs(): Kernel[] { return Object.values(this.kernels); }

  /** The next colouring takes as many rounds as the first: the contacts are no longer those of the step before. */
  restart(): void { this.started = false; }

  encode(pass: GPUComputePassEncoder, slot: ManifoldSlot): void {
    const bodies = this.buffers.paramWords.u[PARAMS.bodyCount]!;
    const { begin, repair, classify, ranges, group } = this.kernels;
    const rounds = this.started ? ROUNDS : FIRST_ROUNDS;
    this.started = true;
    pass.setPipeline(repair.pipeline);
    for (let r = 0; r < rounds; r++) {
      pass.setBindGroup(0, this.graph[slot], [r === 0 ? 2 * SLOT : (r & 1) * SLOT]);
      pass.dispatchWorkgroups(Math.ceil(bodies / 64));
    }
    pass.setBindGroup(0, this.graph[slot], [0]);
    pass.setPipeline(begin.pipeline);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(classify.pipeline);
    pass.dispatchWorkgroups(Math.ceil(bodies / 256));
    pass.setBindGroup(0, this.sort);
    pass.setPipeline(ranges.pipeline);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(group.pipeline);
    pass.dispatchWorkgroups(Math.ceil(bodies / 256));
  }

  destroy(): void { this.rounds.destroy(); }
}
