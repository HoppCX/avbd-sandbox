import type { WorldBuffers } from '../buffers.ts';
import { NEIGHBOURHOOD, OWN_GAP } from '../../scene/mesh.ts';
import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { IA, PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import { dispatchCounted } from './dispatch.ts';

type PerParity<T> = readonly [T, T];

/**
 * Contacts with the triangles of solid surfaces. Part of the narrowphase, and only of worlds that have such surfaces.
 *
 * Reads   the tree of the colliders, poses, bodies (still with the last substep's x^t), springs (which ones are broken), manifolds[1 - current], hash
 * Writes  mesh (which triangles are torn, and the pairs), CNT_PAIRS_MESH, CNT_MESH_DROPPED, IA_PAIRS_MESH, and more manifolds
 */
export class MeshPass {
  private plain: Kernel | null = null;
  /** With the contacts of cylinders and hulls. It takes much more code and is compiled when there is the first of them. */
  private convex: Kernel | null = null;

  private constructor(
    private readonly makeTouch: (convex: boolean) => Kernel,
    private readonly buffers: WorldBuffers,
    private readonly kernels: Record<'begin' | 'pairs' | 'args', Kernel>,
    private readonly pairGroup: GPUBindGroup,
    private readonly argsGroup: GPUBindGroup,
    private readonly touchGroups: PerParity<GPUBindGroup>,
  ) {}

  static create(device: GPUDevice, b: WorldBuffers): MeshPass {
    const pairLayout = computeLayout(device, 'mesh.pairs', ['uniform', 'read', 'read', 'read', 'read', 'read', 'read', 'rw', 'rw']);
    const argsLayout = computeLayout(device, 'mesh.args', ['uniform', 'rw', 'rw']);
    const touchLayout = computeLayout(device, 'narrowphase.pairs', ['uniform', 'read', 'read', 'read', 'rw', 'read', 'read', 'rw', 'read']);
    const make = (name: string, module: string, layout: GPUBindGroupLayout, entryPoint?: string, defines = {}): Kernel =>
      kernel(device, { label: `mesh.${name}`, code: wgsl(module), layouts: [layout], entryPoint, defines: { NEIGHBOURHOOD, OWN_GAP, ...defines } });
    const makeTouch = (convex: boolean): Kernel =>
      convex ? make('touch.convex', 'narrow-mesh-convex', touchLayout, undefined, { CANDIDATES: '38u' }) : make('touch', 'narrow-mesh-plain', touchLayout, undefined, { CANDIDATES: '20u' });
    const touch = (c: 0 | 1): GPUBindGroup => bind(device, touchLayout, [
      b.params, b.poses, b.bodies, b.colliders, b.manifolds[c], b.manifolds[1 - c]!, b.hash, b.counters, b.mesh,
    ], 'mesh.touch');
    return new MeshPass(
      makeTouch,
      b,
      {
        begin: make('begin', 'mesh_pairs', pairLayout, 'begin'), pairs: make('pairs', 'mesh_pairs', pairLayout), args: make('args', 'mesh_args', argsLayout),
      },
      bind(device, pairLayout, [b.params, b.bvh, b.leaves, b.colliders, b.poses, b.bodies, b.springs, b.mesh, b.counters], 'mesh.pairs'),
      bind(device, argsLayout, [b.params, b.counters, b.indirect], 'mesh.args'),
      [touch(0), touch(1)],
    );
  }

  needs(): Kernel[] { return [...Object.values(this.kernels), this.touch]; }

  private get touch(): Kernel {
    const { hulls, cylinders } = this.buffers.holds;
    return hulls || cylinders ? (this.convex ??= this.makeTouch(true)) : (this.plain ??= this.makeTouch(false));
  }

  /** After the tree has been built and before the manifolds of this substep are counted. */
  encodePairs(pass: GPUComputePassEncoder): void {
    const { kernels, buffers } = this;
    pass.setBindGroup(0, this.pairGroup);
    pass.setPipeline(kernels.begin.pipeline);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(kernels.pairs.pipeline);
    pass.dispatchWorkgroups(Math.ceil(buffers.paramWords.u[PARAMS.triangleCount]! / 64));
    pass.setBindGroup(0, this.argsGroup);
    pass.setPipeline(kernels.args.pipeline);
    pass.dispatchWorkgroups(1);
  }

  /** Between the first and the last kernel of the narrowphase. */
  encodeContacts(pass: GPUComputePassEncoder, current: 0 | 1): void {
    pass.setBindGroup(0, this.touchGroups[current]);
    pass.setPipeline(this.touch.pipeline);
    dispatchCounted(pass, this.buffers, IA.PAIRS_MESH, this.buffers.caps.meshPairs);
  }
}
