import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, createKernel, type BindingKind } from '../kernel.ts';
import { IA, PARAMS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import { dispatchCounted, mostManifolds, mostPairs } from './dispatch.ts';

const GROUP = 64;
const CONTACT_BINDINGS: readonly BindingKind[] = ['uniform', 'read', 'read', 'read', 'rw', 'read', 'read', 'rw'];
type PerParity<T> = readonly [T, T];

interface Kernels {
  begin: GPUComputePipeline;
  clear: GPUComputePipeline;
  insert: GPUComputePipeline;
  box: GPUComputePipeline;
  round: GPUComputePipeline;
  plane: GPUComputePipeline;
  finish: GPUComputePipeline;
}

/**
 * Turns collider pairs and planes into contact manifolds, warm-started from the previous substep (Sec. 3.3, 3.7).
 *
 * Reads   poses (p.w = speculative margin), bodies (x0q must still be the previous substep's rotation; mass), colliders, planes,
 *         pairs with CNT_PAIRS_BOX and CNT_PAIRS_OTHER, exclusion lists, manifolds[1 - current]
 * Writes  manifolds[current], hash
 *         counters    CNT_PREV_MANIFOLDS takes over the CNT_MANIFOLDS left by the last call, so nobody else may reset that one.
 *                     Then CNT_MANIFOLDS (stored), CNT_CONTACTS, CNT_MANIFOLDS_DROPPED (did not fit) are counted afresh.
 *         indirect    IA_PAIRS_*, IA_PREV_MANIFOLDS, IA_MANIFOLDS, all for workgroups of 64
 *
 * To forget all warm-start data, zero CNT_MANIFOLDS before encoding.
 *
 * Lambda and k are carried over unscaled; the solver's init pass applies Eq. 19. A new contact has both zero, and CONTACT_STICK set.
 */
export class Narrowphase {
  private constructor(
    private readonly buffers: WorldBuffers,
    private readonly kernels: Kernels,
    private readonly setup: GPUBindGroup,
    private readonly hash: PerParity<GPUBindGroup>,
    private readonly pairs: PerParity<GPUBindGroup>,
    private readonly planes: PerParity<GPUBindGroup>,
  ) {}

  static async create(device: GPUDevice, buffers: WorldBuffers): Promise<Narrowphase> {
    const setupLayout = computeLayout(device, 'narrowphase.setup', ['uniform', 'rw', 'rw']);
    const hashLayout = computeLayout(device, 'narrowphase.hash', ['uniform', 'read', 'rw', 'rw']);
    const pairLayout = computeLayout(device, 'narrowphase.pairs', [...CONTACT_BINDINGS, 'read']);
    const planeLayout = computeLayout(device, 'narrowphase.planes', [...CONTACT_BINDINGS, 'uniform', 'read']);
    const kernel = (name: string, module: string, layout: GPUBindGroupLayout, entryPoint?: string): Promise<GPUComputePipeline> =>
      createKernel(device, { label: `narrowphase.${name}`, code: wgsl(module), layouts: [layout], entryPoint, defines: { PLANES: buffers.caps.planes } });
    const [begin, clear, insert, box, round, plane, finish] = await Promise.all([
      kernel('begin', 'narrow-setup', setupLayout, 'begin'),
      kernel('hash.clear', 'manifold-hash-build', hashLayout, 'clear'),
      kernel('hash.insert', 'manifold-hash-build', hashLayout, 'insert'),
      kernel('box', 'narrow-box', pairLayout),
      kernel('round', 'narrow-round', pairLayout),
      kernel('plane', 'narrow-plane', planeLayout),
      kernel('finish', 'narrow-setup', setupLayout, 'finish'),
    ]);

    const b = buffers;
    const perParity = (make: (current: 0 | 1) => GPUBindGroup): PerParity<GPUBindGroup> => [make(0), make(1)];
    const shared = (current: 0 | 1): GPUBuffer[] =>
      [b.params, b.poses, b.bodies, b.colliders, b.manifolds[current], b.manifolds[1 - current]!, b.hash, b.counters];
    return new Narrowphase(
      buffers,
      { begin, clear, insert, box, round, plane, finish },
      bind(device, setupLayout, [b.params, b.counters, b.indirect], 'narrowphase.setup'),
      perParity((c) => bind(device, hashLayout, [b.params, b.manifolds[1 - c]!, b.hash, b.counters], 'narrowphase.hash')),
      perParity((c) => bind(device, pairLayout, [...shared(c), b.pairs], 'narrowphase.pairs')),
      perParity((c) => bind(device, planeLayout, [...shared(c), b.planes, b.adjacency], 'narrowphase.planes')),
    );
  }

  /** Writes `manifolds[current]`, reading last step's contacts from the other one. */
  encode(pass: GPUComputePassEncoder, current: 0 | 1): void {
    const { kernels, buffers } = this;
    pass.setBindGroup(0, this.setup);
    pass.setPipeline(kernels.begin);
    pass.dispatchWorkgroups(1);

    pass.setBindGroup(0, this.hash[current]);
    pass.setPipeline(kernels.clear);
    pass.dispatchWorkgroups(Math.ceil(buffers.caps.hash / (4 * GROUP)));
    pass.setPipeline(kernels.insert);
    dispatchCounted(pass, buffers, IA.PREV_MANIFOLDS, mostManifolds(buffers));

    pass.setBindGroup(0, this.pairs[current]);
    pass.setPipeline(kernels.box);
    dispatchCounted(pass, buffers, IA.PAIRS_BOX, mostPairs(buffers));
    pass.setPipeline(kernels.round);
    dispatchCounted(pass, buffers, IA.PAIRS_OTHER, mostPairs(buffers));

    const words = buffers.paramWords.u;
    if (words[PARAMS.planeCount]! > 0 && words[PARAMS.colliderCount]! > 0) {
      pass.setBindGroup(0, this.planes[current]);
      pass.setPipeline(kernels.plane);
      pass.dispatchWorkgroups(Math.ceil(words[PARAMS.colliderCount]! / GROUP));
    }

    pass.setBindGroup(0, this.setup);
    pass.setPipeline(kernels.finish);
    pass.dispatchWorkgroups(1);
  }
}
