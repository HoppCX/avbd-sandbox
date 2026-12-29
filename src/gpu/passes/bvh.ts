import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import { RadixSort, type SortJob } from './sort.ts';

/** Leaves (or nodes) consumed by one workgroup of the build kernel; it emits the four levels above them. */
const BUILD_GROUP = 256;
const SLOT = 256;
/** 4^16 leaves would need 5 build steps; no buffer gets there. */
const MAX_BUILD_STEPS = 5;

/**
 * Collider boxes and the implicit 4-ary tree over them.
 *
 * Dispatches: margins, boxes, bounds, keys, sort (1, 12 or 20), and one build step per four tree levels.
 * All sizes come from buffers.paramWords, so `colliderCount` and `bvhLeafCount` (= nextPow4(colliderCount)) must be up to date there
 * as well as in the uniform.
 */
export class Bvh {
  private readonly marginGroup: GPUBindGroup;
  private readonly boxGroup: GPUBindGroup;
  private readonly refitBoxGroup: GPUBindGroup;
  private readonly boundsGroup: GPUBindGroup;
  private readonly keysGroup: GPUBindGroup;
  private readonly buildGroups: GPUBindGroup[] = [];
  private readonly sort: SortJob;
  private readonly owned: GPUBuffer[] = [];
  private readonly refitSweep: GPUBuffer;
  /** Collider count of the tree in the buffers; while it stays the same, the empty padding nodes need not be written again. */
  private builtCount = -1;

  private constructor(private readonly device: GPUDevice, private readonly buffers: WorldBuffers, private readonly kernels: BvhKernels, sorter: RadixSort) {
    const b = buffers, k = kernels;
    const make = (label: string, size: number, usage: number): GPUBuffer => {
      const buffer = device.createBuffer({ label, size, usage });
      this.owned.push(buffer);
      return buffer;
    };
    const { STORAGE, UNIFORM, COPY_DST } = GPUBufferUsage;
    const records = make('bvh.records', Math.ceil(b.caps.colliders / 64) * 64, STORAGE);
    const region = make('bvh.region', 32, STORAGE);
    const stepSweep = make('bvh.sweep.step', 16, UNIFORM);
    this.refitSweep = make('bvh.sweep.refit', 16, UNIFORM | COPY_DST);
    const levels = make('bvh.levels', SLOT * MAX_BUILD_STEPS, UNIFORM | COPY_DST);
    const levelWords = new Uint32Array((SLOT / 4) * MAX_BUILD_STEPS);
    for (let s = 0; s < MAX_BUILD_STEPS; s++) levelWords[(SLOT / 4) * s] = 4 * s;
    device.queue.writeBuffer(levels, 0, levelWords);

    this.marginGroup = bind(device, k.marginLayout, [b.params, b.bodies, b.velocities, b.poses], 'bvh.margin');
    const box = (sweep: GPUBuffer): GPUBindGroup =>
      bind(device, k.boxLayout, [b.params, sweep, b.colliders, b.bodies, b.velocities, b.poses, b.aabbs, records], 'bvh.boxes');
    this.boxGroup = box(stepSweep);
    this.refitBoxGroup = box(this.refitSweep);
    this.boundsGroup = bind(device, k.boundsLayout, [b.params, records, region, b.counters], 'bvh.bounds');
    this.keysGroup = bind(device, k.keysLayout, [b.params, region, b.aabbs, b.keys, b.leaves], 'bvh.keys');
    for (let s = 0; s < MAX_BUILD_STEPS; s++) {
      this.buildGroups.push(bind(device, k.buildLayout, [b.params, { buffer: levels, offset: SLOT * s, size: 16 }, b.bvh, b.aabbs, b.leaves], 'bvh.build'));
    }
    this.sort = sorter.job({ keys: b.keys, values: b.leaves, keysAlt: b.keysAlt, valuesAlt: b.leavesAlt }, b.caps.colliders);
  }

  static create(device: GPUDevice, buffers: WorldBuffers): Bvh {
    return new Bvh(device, buffers, bvhKernels(device), RadixSort.create(device));
  }

  /** What building and refitting the tree takes at the present counts. */
  needs(): Kernel[] {
    const { margin, boxes, bounds, keys, fromLeaves, fromNodes } = this.kernels;
    const many = this.buffers.paramWords.u[PARAMS.bvhLeafCount]! > BUILD_GROUP;
    return [margin, boxes, bounds, keys, ...this.sort.needs(this.counts().colliders), fromLeaves, ...(many ? [fromNodes] : [])];
  }

  /**
   * Margins, boxes and a tree for the substep that starts at the current poses and velocities. Also zeroes the pair counters. Without `sort` the
   * leaves keep the order of the last build, which must have been of the same colliders: the same pairs are found, in a tree that gets a little
   * looser the further things have moved since.
   */
  encodeBuild(pass: GPUComputePassEncoder, sort = true): void {
    const { colliders, bodies } = this.counts();
    pass.setPipeline(this.kernels.margin.pipeline);
    pass.setBindGroup(0, this.marginGroup);
    pass.dispatchWorkgroups(Math.ceil(bodies / 64));
    this.boxes(pass, this.boxGroup, colliders);
    // Always runs: without colliders the pair counters still have to be reset.
    pass.setPipeline(this.kernels.bounds.pipeline);
    pass.setBindGroup(0, this.boundsGroup);
    pass.dispatchWorkgroups(1);
    if (sort || colliders !== this.builtCount) {
      pass.setPipeline(this.kernels.keys.pipeline);
      pass.setBindGroup(0, this.keysGroup);
      pass.dispatchWorkgroups(Math.ceil(colliders / 64));
      this.sort.encode(pass, colliders);
    }
    this.tree(pass, colliders !== this.builtCount);
    this.builtCount = colliders;
  }

  /**
   * Moves the boxes to the poses reached after solving and refits the tree without sorting, for ray queries and traced lighting.
   * Boxes also cover `backSeconds` of motion into the past, so that poses interpolated between two ticks stay inside.
   * Needs an earlier encodeBuild with the same collider count; leaves poses[i].p.w and the pairs alone.
   * At most one distinct `backSeconds` per submit.
   */
  encodeRefit(pass: GPUComputePassEncoder, backSeconds = 0): void {
    const { colliders } = this.counts();
    if (colliders !== this.builtCount) throw new Error('BVH refit without a matching build');
    const words = new ArrayBuffer(16);
    new Float32Array(words)[0] = backSeconds;
    new Uint32Array(words)[1] = 1;
    this.device.queue.writeBuffer(this.refitSweep, 0, words);
    this.boxes(pass, this.refitBoxGroup, colliders);
    this.tree(pass, false);
  }

  destroy(): void {
    this.owned.forEach((b) => b.destroy());
    this.sort.destroy();
  }

  private counts(): { colliders: number; bodies: number } {
    const u = this.buffers.paramWords.u;
    return { colliders: u[PARAMS.colliderCount]!, bodies: u[PARAMS.bodyCount]! };
  }

  private boxes(pass: GPUComputePassEncoder, group: GPUBindGroup, colliders: number): void {
    pass.setPipeline(this.kernels.boxes.pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(colliders / 64));
  }

  private tree(pass: GPUComputePassEncoder, withPadding: boolean): void {
    const u = this.buffers.paramWords.u;
    const leafCount = u[PARAMS.bvhLeafCount]!, colliders = u[PARAMS.colliderCount]!;
    if (leafCount < colliders) throw new Error(`bvhLeafCount ${leafCount} does not cover ${colliders} colliders`);
    let nodes = withPadding ? leafCount : colliders;
    let size = leafCount;
    for (let step = 0; step === 0 || size > 1; step++) {
      nodes = Math.max(1, Math.ceil(nodes / BUILD_GROUP));
      pass.setPipeline((step === 0 ? this.kernels.fromLeaves : this.kernels.fromNodes).pipeline);
      pass.setBindGroup(0, this.buildGroups[step]!);
      pass.dispatchWorkgroups(nodes);
      size /= BUILD_GROUP;
    }
  }
}

type BvhKernels = ReturnType<typeof bvhKernels>;

function bvhKernels(device: GPUDevice) {
  const marginLayout = computeLayout(device, 'bvh.margin', ['uniform', 'read', 'read', 'rw']);
  const boxLayout = computeLayout(device, 'bvh.boxes', ['uniform', 'uniform', 'read', 'read', 'read', 'read', 'rw', 'rw']);
  const boundsLayout = computeLayout(device, 'bvh.bounds', ['uniform', 'read', 'rw', 'rw']);
  const keysLayout = computeLayout(device, 'bvh.keys', ['uniform', 'read', 'read', 'rw', 'rw']);
  const buildLayout = computeLayout(device, 'bvh.build', ['uniform', 'uniform', 'rw', 'read', 'rw']);
  const make = (label: string, module: string, layout: GPUBindGroupLayout, entryPoint?: string): Kernel =>
    kernel(device, { label, code: wgsl(module), layouts: [layout], entryPoint });
  return {
    marginLayout, boxLayout, boundsLayout, keysLayout, buildLayout,
    margin: make('bvh.margin', 'bvh_margin', marginLayout),
    boxes: make('bvh.boxes', 'bvh_aabb', boxLayout),
    bounds: make('bvh.bounds', 'bvh_bounds', boundsLayout),
    keys: make('bvh.keys', 'bvh_keys', keysLayout),
    fromLeaves: make('bvh.fromLeaves', 'bvh_build', buildLayout, 'fromLeaves'),
    fromNodes: make('bvh.fromNodes', 'bvh_build', buildLayout, 'fromNodes'),
  };
}
