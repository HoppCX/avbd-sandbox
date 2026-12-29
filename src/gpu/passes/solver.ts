import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { IA, JACOBI_COLOR, MAX_COLORS, PARAMS, PF } from '../layout.ts';
import { wgsl } from '../shader.ts';
import { AdjacencyPass, type ManifoldSlot } from './adjacency.ts';
import { ColoringPass } from './coloring.ts';
import { dispatchCounted, mostManifolds } from './dispatch.ts';
import { FinishPass } from './finish.ts';
import { InitPass, dispatchLinks, present } from './init.ts';
import { STIFFNESS_DEFINES as defines } from './numerics.ts';
import type { Scan } from './scan.ts';

export type { ManifoldSlot } from './adjacency.ts';

const SLOT = 256;
const SLOT_OFFSETS = Uint32Array.from({ length: 2 * MAX_COLORS }, (_, i) => i * SLOT);

type DualKernels = Record<'contacts' | 'joints' | 'springs' | 'tets', Kernel>;

/**
 * Augmented Vertex Block Descent on the GPU (Algorithm 1). One substep, after the narrowphase has filled `manifolds[slot]`,
 * CNT.MANIFOLDS and IA.MANIFOLDS (workgroups of 64); at most mostManifolds() of them, see dispatch.ts:
 *
 *     encodeAdjacency(pass, slot); encodeColoring(pass); encodeInit(pass, slot);
 *     encodeIterations(pass, slot, iterations); encodeFinish(pass, slot);
 *
 * Every method only records dispatches, so the caller decides where compute passes begin and end. Counts, flags and the colour
 * limit are taken from `buffers.paramWords` while recording; the uploaded uniform must agree with it at submit time.
 *
 * Params.colorLimit trades dispatches for Gauss-Seidel quality: an iteration records colorLimit + 2 primal dispatches whether or
 * not the colours are used. Set it to a recent CNT.COLORS plus a little slack; bodies above it are solved Jacobi style, not lost.
 */
export class Solver {
  private constructor(
    private readonly buffers: WorldBuffers,
    private readonly scan: Scan,
    private readonly adjacency: AdjacencyPass,
    private readonly coloring: ColoringPass,
    private readonly init: InitPass,
    private readonly finish: FinishPass,
    /** Large scenes are mostly contacts, and without the code for links the kernel needs fewer registers and runs more bodies at a time. */
    private readonly primal: Record<'contacts' | 'links', Kernel>,
    private readonly copy: Kernel,
    private readonly dual: DualKernels,
    private readonly dualLast: DualKernels,
    private readonly groups: {
      primal: readonly [GPUBindGroup, GPUBindGroup];
      slots: GPUBindGroup;
      copy: GPUBindGroup;
      contacts: readonly [GPUBindGroup, GPUBindGroup];
      links: GPUBindGroup;
    },
    private readonly slots: GPUBuffer,
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers, scan: Scan): Solver {
    const primalLayout = computeLayout(device, 'primal', ['uniform', 'rw', 'read', 'read', 'read', 'read', 'read', 'read', 'read']);
    const slotLayout = computeLayout(device, 'primal.slot', ['uniform-dynamic']);
    const copyLayout = computeLayout(device, 'primal.copy', ['rw', 'read']);
    const contactLayout = computeLayout(device, 'dual.contacts', ['uniform', 'read', 'rw', 'read', 'read', 'read']);
    const linkLayout = computeLayout(device, 'dual.links', ['uniform', 'read', 'read', 'rw', 'rw', 'rw', 'rw', 'rw']);

    const dualKernels = (last: boolean): DualKernels => {
      const constants = { LAST: last ? 1 : 0 };
      const link = (entryPoint: string): Kernel =>
        kernel(device, { label: `dual.${entryPoint}`, code: wgsl('dual_links'), entryPoint, layouts: [linkLayout], defines, constants });
      return {
        contacts: kernel(device, { label: 'dual.contacts', code: wgsl('dual_contacts'), layouts: [contactLayout], defines: { ...defines, ...buffers.meshDefines }, constants }),
        joints: link('dualJoints'), springs: link('dualSprings'), tets: link('dualTets'),
      };
    };

    const primal = (links: boolean): Kernel =>
      kernel(device, { label: links ? 'primal' : 'primal.contacts', code: wgsl('primal'), layouts: [primalLayout, slotLayout], defines: { ...defines, ...buffers.meshDefines }, constants: { LINKS: links ? 1 : 0 } });

    // One 256-byte slot { colour, stabilize } per colour, then the same again for the post-stabilisation sweep.
    const slots = device.createBuffer({ label: 'primal.slots', size: 2 * MAX_COLORS * SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const words = new Uint32Array(slots.size / 4);
    for (let i = 0; i < 2 * MAX_COLORS; i++) words.set([i % MAX_COLORS, i < MAX_COLORS ? 0 : 1], (i * SLOT) / 4);
    device.queue.writeBuffer(slots, 0, words);

    const primalGroup = (slot: ManifoldSlot): GPUBindGroup => bind(device, primalLayout, [
      buffers.params, buffers.poses, buffers.bodies, buffers.manifolds[slot], buffers.joints, buffers.springs, buffers.tets,
      buffers.adjacency, buffers.order,
    ], 'primal');
    const contactGroup = (slot: ManifoldSlot): GPUBindGroup => bind(device, contactLayout, [
      buffers.params, buffers.counters, buffers.manifolds[slot], buffers.poses, buffers.bodies, buffers.adjacency,
    ], 'dual.contacts');
    return new Solver(
      buffers, scan, AdjacencyPass.create(device, buffers, scan), ColoringPass.create(device, buffers), InitPass.create(device, buffers), FinishPass.create(device, buffers),
      { contacts: primal(false), links: primal(true) },
      kernel(device, { label: 'primal.copy', code: wgsl('primal_copy'), layouts: [copyLayout] }),
      dualKernels(false), dualKernels(true), {
      primal: [primalGroup(0), primalGroup(1)],
      slots: bind(device, slotLayout, [{ buffer: slots, size: 16 }], 'primal.slot'),
      copy: bind(device, copyLayout, [buffers.poses, buffers.order], 'primal.copy'),
      contacts: [contactGroup(0), contactGroup(1)],
      links: bind(device, linkLayout, [
        buffers.params, buffers.poses, buffers.bodies, buffers.joints, buffers.springs, buffers.tets, buffers.adjacency,
        buffers.breaks,
      ], 'dual.links'),
    }, slots);
  }

  /** What a substep takes with the links that are there now. */
  needs(): Kernel[] {
    const { buffers, scan, adjacency, coloring, init, finish, copy, dual, dualLast } = this;
    const closing = [dual, dualLast].flatMap((kernels) => [kernels.contacts, ...present(buffers, kernels).map(([links]) => links)]);
    return [...scan.needs(), ...adjacency.needs(), ...coloring.needs(), ...init.needs(), this.primalNow(), copy, ...closing, ...finish.needs()];
  }

  /** What the first joint or spring of a scene adds to needs(). */
  linkNeeds(kind: 'joints' | 'springs'): Kernel[] { return [this.primal.links, this.init.link(kind), this.dual[kind], this.dualLast[kind]]; }

  private primalNow(): Kernel {
    const { u } = this.buffers.paramWords;
    return u[PARAMS.jointCount]! + u[PARAMS.springCount]! + u[PARAMS.tetCount]! + u[PARAMS.bendCount]! > 0 ? this.primal.links : this.primal.contacts;
  }

  /** vec4f per body: speed, load / weight, solver colour (31 = Jacobi, -1 = not solved), constraint error in metres. */
  get bodyInfo(): GPUBuffer { return this.finish.bodyInfo; }

  encodeAdjacency(pass: GPUComputePassEncoder, slot: ManifoldSlot): void { this.adjacency.encode(pass, slot); }

  /** Call when contacts and links have been replaced from outside. */
  restartColoring(): void { this.coloring.restart(); }

  /** Follows the lists that encodeAdjacency has made. */
  encodeColoring(pass: GPUComputePassEncoder): void { this.coloring.encode(pass); }

  /** poses must hold x^t; afterwards it holds the initial guess and `bodies` holds x^t and y. */
  encodeInit(pass: GPUComputePassEncoder, slot: ManifoldSlot): void { this.init.encode(pass, slot); }

  /** Algorithm 1, lines 7-36. */
  encodeIterations(pass: GPUComputePassEncoder, slot: ManifoldSlot, iterations: number): void {
    for (let n = 0; n < iterations; n++) {
      this.encodePrimal(pass, slot);
      this.encodeDual(pass, slot, n === iterations - 1);
    }
  }

  /** Lines 8-25: one sweep over the colours. Exposed so that a profiler can time it apart from the dual update. */
  encodePrimal(pass: GPUComputePassEncoder, slot: ManifoldSlot, stabilize = false): void {
    const { buffers } = this, { u } = buffers.paramWords;
    const first = stabilize ? MAX_COLORS : 0;
    const limit = Math.min(u[PARAMS.colorLimit]!, JACOBI_COLOR), bodies = u[PARAMS.bodyCount]!;
    const solve = (color: number): void => {
      pass.setBindGroup(1, this.groups.slots, SLOT_OFFSETS, first + color, 1);
      dispatchCounted(pass, buffers, IA.COLOR0 + color, bodies);
    };
    pass.setPipeline(this.primalNow().pipeline);
    pass.setBindGroup(0, this.groups.primal[slot]);
    for (let color = 0; color < limit; color++) solve(color);
    solve(JACOBI_COLOR);
    pass.setPipeline(this.copy.pipeline);
    pass.setBindGroup(0, this.groups.copy);
    dispatchCounted(pass, buffers, IA.COLOR0 + JACOBI_COLOR, bodies);
  }

  /** Lines 26-35. The last update of a step also records sticking, loads and breakage. */
  encodeDual(pass: GPUComputePassEncoder, slot: ManifoldSlot, last: boolean): void {
    const u = this.buffers.paramWords.u;
    // VBD has no dual state; it still needs the closing sweep, which measures the forces.
    if ((u[PARAMS.flags]! & PF.VBD) !== 0 && !last) return;
    const kernels = last ? this.dualLast : this.dual;
    pass.setPipeline(kernels.contacts.pipeline);
    pass.setBindGroup(0, this.groups.contacts[slot]);
    dispatchCounted(pass, this.buffers, IA.MANIFOLDS, mostManifolds(this.buffers));
    pass.setBindGroup(0, this.groups.links);
    dispatchLinks(pass, this.buffers, kernels);
  }

  /**
   * Line 37 and the display values. With post-stabilisation (Section 6) the velocity is taken first; one sweep with alpha = 0 then
   * removes the remaining position error without turning it into motion. The multipliers are left alone for the same reason.
   * Only the last substep of a tick is ever displayed.
   */
  encodeFinish(pass: GPUComputePassEncoder, slot: ManifoldSlot, last = true): void {
    this.finish.encodeVelocities(pass);
    if ((this.buffers.paramWords.u[PARAMS.flags]! & PF.POST_STABILIZE) !== 0) this.encodePrimal(pass, slot, true);
    if (last) this.finish.encodeInfo(pass, slot);
  }

  destroy(): void {
    this.adjacency.destroy();
    this.coloring.destroy();
    this.finish.destroy();
    this.slots.destroy();
  }
}
