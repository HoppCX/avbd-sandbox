import { nextPow2, type WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, lateWgsl, type BindingKind, type Kernel } from '../kernel.ts';
import { IA, PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import { dispatchCounted, mostManifolds, mostPairs } from './dispatch.ts';
import { MeshPass } from './mesh.ts';

const GROUP = 64;
const CONTACT_BINDINGS: readonly BindingKind[] = ['uniform', 'read', 'read', 'read', 'rw', 'read', 'read', 'rw'];
type PerParity<T> = readonly [T, T];

/** Cylinders and hulls have kernels of their own, which are asked for when the first of them is in the world. */
const CONVEX = {
  hull: { module: 'narrow-hull', polyhedra: 2, candidates: 100 },
  cylinder: { module: 'narrow-cylinder', polyhedra: 1, candidates: 72 },
  roundConvex: { module: 'narrow-round-convex', polyhedra: 1, candidates: 4 },
  convexPlane: { module: 'narrow-convex-plane', polyhedra: 1, candidates: 32 },
} as const;

type Kernels = Record<'begin' | 'clear' | 'insert' | 'box' | 'round' | 'plane' | 'finish', Kernel>;

/**
 * Turns collider pairs and planes into contact manifolds, warm-started from the previous substep (Sec. 3.3, 3.7).
 *
 * Reads   poses (p.w = speculative margin), bodies (x0q must still be the previous substep's rotation; mass), colliders, planes,
 *         pairs with CNT_PAIRS_BOX and CNT_PAIRS_OTHER, exclusion lists, manifolds[1 - current]
 * Writes  manifolds[current], hash
 *         counters    CNT_PREV_MANIFOLDS takes over the CNT_MANIFOLDS left by the last call, so nobody else may reset that one.
 *                     Then CNT_MANIFOLDS (stored), CNT_CONTACTS, CNT_MANIFOLDS_DROPPED (did not fit) are counted afresh.
 *         indirect    IA_PAIRS_*, IA_PREV_MANIFOLDS, IA_HASH, IA_MANIFOLDS, all for workgroups of 64
 *
 * To forget all warm-start data, zero CNT_MANIFOLDS before encoding.
 *
 * Lambda and k are carried over unscaled; the solver's init pass applies Eq. 19. A new contact has both zero, and CONTACT_STICK set.
 */
export class Narrowphase {
  private readonly convex = new Map<keyof typeof CONVEX, Kernel>();

  private constructor(
    private readonly device: GPUDevice,
    private readonly layouts: { pairs: GPUBindGroupLayout; planes: GPUBindGroupLayout },
    private readonly buffers: WorldBuffers,
    private readonly kernels: Kernels,
    private readonly setup: GPUBindGroup,
    private readonly hash: PerParity<GPUBindGroup>,
    private readonly pairs: PerParity<GPUBindGroup>,
    private readonly planes: PerParity<GPUBindGroup>,
    private readonly mesh: MeshPass | null,
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers): Narrowphase {
    const setupLayout = computeLayout(device, 'narrowphase.setup', ['uniform', 'rw', 'rw']);
    const hashLayout = computeLayout(device, 'narrowphase.hash', ['uniform', 'read', 'rw', 'rw']);
    const pairLayout = computeLayout(device, 'narrowphase.pairs', [...CONTACT_BINDINGS, 'read']);
    const planeLayout = computeLayout(device, 'narrowphase.planes', [...CONTACT_BINDINGS, 'uniform', 'read']);
    const make = (name: string, module: string, layout: GPUBindGroupLayout, entryPoint?: string): Kernel =>
      kernel(device, { label: `narrowphase.${name}`, code: wgsl(module), layouts: [layout], entryPoint, defines: { PLANES: buffers.caps.planes } });
    const kernels: Kernels = {
      begin: make('begin', 'narrow-setup', setupLayout, 'begin'),
      clear: make('hash.clear', 'manifold-hash-build', hashLayout, 'clear'),
      insert: make('hash.insert', 'manifold-hash-build', hashLayout, 'insert'),
      box: make('box', 'narrow-box', pairLayout),
      round: make('round', 'narrow-round', pairLayout),
      plane: make('plane', 'narrow-plane', planeLayout),
      finish: make('finish', 'narrow-setup', setupLayout, 'finish'),
    };

    const b = buffers;
    const perParity = (make: (current: 0 | 1) => GPUBindGroup): PerParity<GPUBindGroup> => [make(0), make(1)];
    const shared = (current: 0 | 1): GPUBuffer[] =>
      [b.params, b.poses, b.bodies, b.colliders, b.manifolds[current], b.manifolds[1 - current]!, b.hash, b.counters];
    const made = new Narrowphase(
      device,
      { pairs: pairLayout, planes: planeLayout },
      buffers,
      kernels,
      bind(device, setupLayout, [b.params, b.counters, b.indirect], 'narrowphase.setup'),
      perParity((c) => bind(device, hashLayout, [b.params, b.manifolds[1 - c]!, b.hash, b.counters], 'narrowphase.hash')),
      perParity((c) => bind(device, pairLayout, [...shared(c), b.pairs], 'narrowphase.pairs')),
      perParity((c) => bind(device, planeLayout, [...shared(c), b.planes, b.adjacency], 'narrowphase.planes')),
      buffers.caps.triangles > 0 ? MeshPass.create(device, buffers) : null,
    );
    made.needs(); // puts the kernels in line that the shapes of the scene ask for
    return made;
  }

  needs(): Kernel[] {
    const { plane, ...always } = this.kernels, planes = this.buffers.paramWords.u[PARAMS.planeCount]! > 0;
    return [...Object.values(always), ...(planes ? [plane] : []), ...this.convexPairs(), ...(planes && this.anyConvex ? [this.convexKernel('convexPlane')] : []), ...(this.mesh?.needs() ?? [])];
  }

  private get anyConvex(): boolean { return this.buffers.holds.hulls || this.buffers.holds.cylinders; }

  private convexPairs(): Kernel[] {
    const { hulls, cylinders } = this.buffers.holds;
    return [
      ...(hulls ? [this.convexKernel('hull')] : []), ...(cylinders ? [this.convexKernel('cylinder')] : []),
      ...(hulls || cylinders ? [this.convexKernel('roundConvex')] : []),
    ];
  }

  private convexKernel(name: keyof typeof CONVEX): Kernel {
    let made = this.convex.get(name);
    if (!made) {
      const { module, polyhedra, candidates } = CONVEX[name], onPlanes = name === 'convexPlane';
      made = kernel(this.device, {
        label: `narrowphase.${name}`, code: lateWgsl(module), late: true, layouts: [onPlanes ? this.layouts.planes : this.layouts.pairs],
        defines: { POLYHEDRA: polyhedra, CANDIDATES: `${candidates}u`, ...(onPlanes ? { PLANES: this.buffers.caps.planes } : {}) },
      });
      this.convex.set(name, made);
    }
    return made;
  }

  /** Writes `manifolds[current]`, reading last step's contacts from the other one. */
  encode(pass: GPUComputePassEncoder, current: 0 | 1): void {
    const { kernels, buffers } = this;
    this.mesh?.encodePairs(pass);
    pass.setBindGroup(0, this.setup);
    pass.setPipeline(kernels.begin.pipeline);
    pass.dispatchWorkgroups(1);

    pass.setBindGroup(0, this.hash[current]);
    pass.setPipeline(kernels.clear.pipeline);
    dispatchCounted(pass, buffers, IA.HASH, Math.min(buffers.caps.hash, Math.max(64, nextPow2(2 * mostManifolds(buffers)))) / 4);
    pass.setPipeline(kernels.insert.pipeline);
    dispatchCounted(pass, buffers, IA.PREV_MANIFOLDS, mostManifolds(buffers));

    pass.setBindGroup(0, this.pairs[current]);
    pass.setPipeline(kernels.box.pipeline);
    dispatchCounted(pass, buffers, IA.PAIRS_BOX, mostPairs(buffers));
    pass.setPipeline(kernels.round.pipeline);
    dispatchCounted(pass, buffers, IA.PAIRS_OTHER, mostPairs(buffers));
    for (const k of this.convexPairs()) {
      pass.setPipeline(k.pipeline);
      dispatchCounted(pass, buffers, IA.PAIRS_OTHER, mostPairs(buffers));
    }

    const words = buffers.paramWords.u;
    if (words[PARAMS.planeCount]! > 0 && words[PARAMS.colliderCount]! > 0) {
      pass.setBindGroup(0, this.planes[current]);
      pass.setPipeline(kernels.plane.pipeline);
      pass.dispatchWorkgroups(Math.ceil(words[PARAMS.colliderCount]! / GROUP));
      if (this.anyConvex) {
        pass.setPipeline(this.convexKernel('convexPlane').pipeline);
        pass.dispatchWorkgroups(Math.ceil(words[PARAMS.colliderCount]! / GROUP));
      }
    }

    this.mesh?.encodeContacts(pass, current);

    pass.setBindGroup(0, this.setup);
    pass.setPipeline(kernels.finish.pipeline);
    pass.dispatchWorkgroups(1);
  }
}
