import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, createKernel } from '../kernel.ts';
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
    private readonly kernels: Record<'begin' | 'repair' | 'classify' | 'ranges' | 'group', GPUComputePipeline>,
    private readonly graph: readonly [GPUBindGroup, GPUBindGroup],
    private readonly sort: GPUBindGroup,
    private readonly rounds: GPUBuffer,
  ) {}

  static async create(device: GPUDevice, buffers: WorldBuffers): Promise<ColoringPass> {
    const graphLayout = computeLayout(device, 'coloring', [
      'uniform', 'uniform-dynamic', 'rw', 'read', 'read', 'read', 'read', 'read', 'read', 'rw',
    ]);
    const sortLayout = computeLayout(device, 'coloring.group', ['uniform', 'rw', 'read', 'rw', 'rw']);
    const kernel = (module: string, entryPoint: string, layout: GPUBindGroupLayout): Promise<GPUComputePipeline> =>
      createKernel(device, { label: `${module}.${entryPoint}`, code: wgsl(module), entryPoint, layouts: [layout] });
    const [begin, repair, classify, ranges, group] = await Promise.all([
      kernel('coloring', 'begin', graphLayout), kernel('coloring', 'repair', graphLayout), kernel('coloring', 'classify', graphLayout),
      kernel('coloring_group', 'ranges', sortLayout), kernel('coloring_group', 'group', sortLayout),
    ]);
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
    return new ColoringPass(buffers, { begin, repair, classify, ranges, group }, [graph(0), graph(1)], sort, rounds);
  }

  encode(pass: GPUComputePassEncoder, slot: ManifoldSlot): void {
    const bodies = this.buffers.paramWords.u[PARAMS.bodyCount]!;
    const { begin, repair, classify, ranges, group } = this.kernels;
    const rounds = this.started ? ROUNDS : FIRST_ROUNDS;
    this.started = true;
    pass.setPipeline(repair);
    for (let r = 0; r < rounds; r++) {
      pass.setBindGroup(0, this.graph[slot], [r === 0 ? 2 * SLOT : (r & 1) * SLOT]);
      pass.dispatchWorkgroups(Math.ceil(bodies / 64));
    }
    pass.setBindGroup(0, this.graph[slot], [0]);
    pass.setPipeline(begin);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(classify);
    pass.dispatchWorkgroups(Math.ceil(bodies / 256));
    pass.setBindGroup(0, this.sort);
    pass.setPipeline(ranges);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(group);
    pass.dispatchWorkgroups(Math.ceil(bodies / 256));
  }

  destroy(): void { this.rounds.destroy(); }
}
