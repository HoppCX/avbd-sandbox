import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import { Bvh } from './bvh.ts';

/** Pairs per workgroup assumed by the indirect dispatches in IA_PAIRS_BOX and IA_PAIRS_OTHER unless create() is told otherwise. */
export const PAIR_WORKGROUP = 64;

export interface BroadphaseOptions {
  /** Workgroup size of the narrowphase kernels that consume the pairs. */
  pairWorkgroup?: number;
}

/**
 * From poses and velocities to candidate pairs.
 *
 * Reads   params, bodies (flags, radius, gravity scale), velocities, poses, colliders, adjacency (exclusion lists)
 * Writes  poses[i].p.w   speculative margin: bound on the motion of any surface point of body i in this substep, plus a resting skin
 *         aabbs, bvh, leaves (keys, keysAlt and leavesAlt are scratch)
 *         pairs          vec2u(i, j) with i < j; box-box in [0, CNT_PAIRS_BOX), the rest in [capacity - CNT_PAIRS_OTHER, capacity)
 *         counters       CNT_PAIRS_BOX, CNT_PAIRS_OTHER (pairs actually stored), CNT_PAIRS_DROPPED (did not fit)
 *         indirect       IA_PAIRS_BOX, IA_PAIRS_OTHER
 *
 * Every pair of eligible colliders that can touch during the substep is reported exactly once. The order of pairs varies from run to run.
 *
 * The caller owns the compute pass, so it can put timestamps around any group of phases:
 *
 *     const broadphase = Broadphase.create(device, buffers);
 *     await compileNow(broadphase.needs());
 *     broadphase.encode(pass);
 *
 * Counts are taken from buffers.paramWords when encoding. After changing them, call buffers.uploadParams() before the submit, and do
 * not record two different counts into one submit.
 */
export class Broadphase {
  private constructor(
    private readonly buffers: WorldBuffers,
    private readonly bvh: Bvh,
    private readonly traverse: Kernel,
    private readonly traverseGroup: GPUBindGroup,
    private readonly args: Kernel,
    private readonly argsGroup: GPUBindGroup,
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers, options: BroadphaseOptions = {}): Broadphase {
    const traverseLayout = computeLayout(device, 'pairs.traverse', ['uniform', 'read', 'read', 'read', 'read', 'rw', 'rw']);
    const argsLayout = computeLayout(device, 'pairs.args', ['uniform', 'rw', 'rw']);
    const b = buffers;
    return new Broadphase(
      buffers, Bvh.create(device, buffers),
      kernel(device, { label: 'pairs.traverse', code: wgsl('pairs_traverse'), layouts: [traverseLayout] }),
      bind(device, traverseLayout, [b.params, b.bvh, b.leaves, b.colliders, b.adjacency, b.pairs, b.counters], 'pairs.traverse'),
      kernel(device, {
        label: 'pairs.args', code: wgsl('pairs_args'), layouts: [argsLayout], defines: { PAIR_WORKGROUP: `${options.pairWorkgroup ?? PAIR_WORKGROUP}u` },
      }),
      bind(device, argsLayout, [b.params, b.counters, b.indirect], 'pairs.args'),
    );
  }

  /** For encodeTree and encodeRefit. */
  treeNeeds(): Kernel[] { return this.bvh.needs(); }

  /** For encode. */
  needs(): Kernel[] { return [...this.treeNeeds(), this.traverse, this.args]; }

  /** The whole broadphase of one substep. For `sort` see Bvh.encodeBuild. */
  encode(pass: GPUComputePassEncoder, sort = true): void {
    this.encodeTree(pass, sort);
    this.encodePairs(pass);
  }

  /** First half: margins, boxes, tree. On its own it makes a world that has not stepped yet, or is being edited while paused, pickable. */
  encodeTree(pass: GPUComputePassEncoder, sort = true): void {
    this.bvh.encodeBuild(pass, sort);
  }

  /** Second half: pairs, counters and indirect arguments. Must follow encodeTree. */
  encodePairs(pass: GPUComputePassEncoder): void {
    pass.setPipeline(this.traverse.pipeline);
    pass.setBindGroup(0, this.traverseGroup);
    pass.dispatchWorkgroups(Math.ceil(this.buffers.paramWords.u[PARAMS.colliderCount]! / 64));
    pass.setPipeline(this.args.pipeline);
    pass.setBindGroup(0, this.argsGroup);
    pass.dispatchWorkgroups(1);
  }

  /** Cheap update of the tree after the solve, so that rays see bodies where they are drawn. See Bvh.encodeRefit. */
  encodeRefit(pass: GPUComputePassEncoder, backSeconds = 0): void {
    this.bvh.encodeRefit(pass, backSeconds);
  }

  destroy(): void {
    this.bvh.destroy();
  }
}
