import type { SceneDesc, SolverParams } from '../scene/types.ts';
import type { GpuPhase, RenderSurface } from '../sim/types.ts';
import { WorldBuffers, type Capacities } from './buffers.ts';
import { areCompiled, compileNow } from './compile.ts';
import type { Kernel } from './kernel.ts';
import { PARAMS } from './layout.ts';
import type { ManifoldSlot } from './passes/adjacency.ts';
import { AirPass } from './passes/air.ts';
import { Broadphase } from './passes/broadphase.ts';
import { FieldPass } from './passes/fields.ts';
import type { ImpactPass } from './passes/impacts.ts';
import { LinkEditor } from './passes/link-edit.ts';
import { Narrowphase } from './passes/narrowphase.ts';
import type { PhaseTimer } from './passes/phase-timer.ts';
import { Raycaster } from './passes/raycast.ts';
import { Scan } from './passes/scan.ts';
import { Solver } from './passes/solver.ts';
import { StatsPass } from './passes/stats.ts';
import { SurfacePicker } from './passes/surface-pick.ts';

/**
 * Ticks between two sorts of the tree. Meanwhile it is refitted, which finds the same pairs. At 60 Hz a body at 10 m/s gets 0.7 m away from its place
 * in the order, and sorting is most of the broadphase: 13 to 21 of its 19 to 27 dispatches beyond 1024 colliders.
 */
const SORT_EVERY = 4;

/**
 * One set of simulation buffers with every pass bound to it. Replaced as a whole when a buffer has to grow. It exists at once, so that its bodies
 * can be drawn; its kernels are compiled in the background, and everything here asks first whether those it needs are there.
 */
export class Engine {
  /** The manifold buffer the latest substep wrote. */
  slot: ManifoldSlot = 0;
  /** Collider count of the tree in the buffers, -1 before the first build. */
  private treeCount = -1;
  private treeCurrent = false;
  /** Ticks since the leaves were sorted. */
  private sortAge = Infinity;
  /** Colliders and kinds of links for which canTick() was true. */
  private tickable = -1;
  /** Looks for impacts while somebody wants to know about them. */
  impacts: ImpactPass | null = null;

  readonly buffers: WorldBuffers;
  private readonly broadphase: Broadphase;
  private readonly narrowphase: Narrowphase;
  readonly solver: Solver;
  readonly stats: StatsPass;
  readonly fields: FieldPass;
  /** Null in a scene in which nothing feels the air. */
  readonly air: AirPass | null;
  readonly links: LinkEditor;
  readonly rays: Raycaster;
  readonly surfacePicker: SurfacePicker;

  constructor(readonly device: GPUDevice, scene: SceneDesc, caps: Capacities, params: SolverParams, surfaces: readonly RenderSurface[]) {
    const buffers = (this.buffers = new WorldBuffers(device, scene, caps, params));
    // What a tick does not need is compiled in this order: pointing at things is the first thing people do.
    this.rays = Raycaster.create(device, buffers);
    this.surfacePicker = SurfacePicker.create(device, buffers, surfaces);
    this.stats = StatsPass.create(device, buffers);
    this.fields = FieldPass.create(device, buffers);
    this.links = LinkEditor.create(device, buffers);
    this.air = AirPass.create(device, buffers, scene);
    this.broadphase = Broadphase.create(device, buffers);
    this.narrowphase = Narrowphase.create(device, buffers);
    this.solver = Solver.create(device, buffers, Scan.create(device));
  }

  /** What a tick takes with the links and planes that are there now. */
  tickNeeds(): Kernel[] { return [...this.broadphase.needs(), ...this.narrowphase.needs(), ...this.solver.needs(), ...(this.air?.needs() ?? [])]; }

  /** Whether all of these are compiled. Asked before every tick, so what is known already is not looked up again. */
  canTick(): boolean {
    const { u } = this.buffers.paramWords;
    const kinds = (u[PARAMS.jointCount]! > 0 ? 1 : 0) + (u[PARAMS.springCount]! > 0 ? 2 : 0) + (u[PARAMS.tetCount]! > 0 ? 4 : 0) + (u[PARAMS.planeCount]! > 0 ? 8 : 0);
    const kind = 16 * u[PARAMS.colliderCount]! + kinds;
    if (kind !== this.tickable && areCompiled(this.tickNeeds())) this.tickable = kind;
    return kind === this.tickable;
  }

  /** What finding the body under the cursor takes. */
  pickNeeds(): Kernel[] { return [...this.broadphase.treeNeeds(), ...this.rays.needs(), ...this.surfacePicker.needs()]; }

  /**
   * Records the pending fields and one tick of params.substeps substeps. With a timer every phase gets passes of its own, otherwise all share one,
   * with timestamps at its edges if `span` says so.
   */
  encodeTick(enc: GPUCommandEncoder, params: Readonly<SolverParams>, timer: PhaseTimer | null, span?: GPUComputePassTimestampWrites): void {
    const { impacts } = this;
    impacts?.encodeStart(enc);
    const first = enc.beginComputePass({ label: 'tick', timestampWrites: span });
    this.fields.encode(first);
    if (timer) first.end();
    const shared = timer ? null : first;
    const phase = (name: GpuPhase, record: (pass: GPUComputePassEncoder) => void): void => {
      const pass = shared ?? timer!.pass(enc, name);
      record(pass);
      if (!shared) pass.end();
    };
    const { air, broadphase, narrowphase, solver } = this;
    const sort = this.sortAge >= SORT_EVERY;
    this.sortAge = sort ? 1 : this.sortAge + 1;
    for (let s = 0; s < params.substeps; s++) {
      const slot: ManifoldSlot = this.slot === 0 ? 1 : 0;
      phase('broadphase', (pass) => { air?.encode(pass); broadphase.encode(pass, sort && s === 0); });
      phase('narrowphase', (pass) => narrowphase.encode(pass, slot));
      phase('coloring', (pass) => { solver.encodeAdjacency(pass, slot); solver.encodeColoring(pass); });
      phase('init', (pass) => solver.encodeInit(pass, slot));
      for (let n = 0; n < params.iterations; n++) {
        phase('primal', (pass) => solver.encodePrimal(pass, slot));
        phase('dual', (pass) => solver.encodeDual(pass, slot, n === params.iterations - 1));
      }
      phase('finish', (pass) => {
        const last = s === params.substeps - 1;
        // The velocities are still those from before the substep.
        impacts?.encode(pass, slot);
        if (last) impacts?.encodeLinks(pass);
        solver.encodeFinish(pass, slot, last);
      });
      this.slot = slot;
    }
    shared?.end();
    impacts?.encodeEnd(enc);
    this.treeCount = this.buffers.paramWords.u[PARAMS.colliderCount]!;
    this.treeCurrent = false;
  }

  /** Bodies were moved, added or removed from outside: the tree no longer matches. */
  invalidateTree(): void {
    this.treeCurrent = false;
    this.sortAge = Infinity;
  }

  /** The bodies are somewhere else entirely: the next refresh sorts them afresh. */
  dropTree(): void {
    this.invalidateTree();
    this.treeCount = -1;
  }

  /** Brings the collision tree up to the present poses, for picking, traced lighting and the overlay. Cheap when it already is. */
  refreshTree(): void {
    if (this.treeCurrent) return;
    const needs = this.broadphase.treeNeeds();
    if (!areCompiled(needs)) {
      void compileNow(needs).catch(() => {});
      return;
    }
    const { buffers } = this;
    const count = buffers.paramWords.u[PARAMS.colliderCount]!;
    const enc = this.device.createCommandEncoder({ label: 'tree' });
    const pass = enc.beginComputePass({ label: 'tree' });
    if (count === this.treeCount) {
      // The renderer may show any moment of the latest tick, so the boxes also cover the way there.
      this.broadphase.encodeRefit(pass, buffers.paramWords.f[PARAMS.dt]!);
    } else {
      this.broadphase.encodeTree(pass);
      this.treeCount = count;
    }
    pass.end();
    this.device.queue.submit([enc.finish()]);
    this.treeCurrent = true;
  }

  /** Takes over the state of an engine with smaller buffers. Counts and links must have been copied by the caller. */
  adopt(from: Engine): void {
    const enc = this.device.createCommandEncoder({ label: 'adopt' });
    const copy = (a: GPUBuffer, b: GPUBuffer): void => enc.copyBufferToBuffer(a, 0, b, 0, Math.min(a.size, b.size));
    const old = from.buffers, now = this.buffers;
    Object.assign(now.holds, old.holds);
    for (const key of ['poses', 'velocities', 'bodies', 'colliders', 'joints', 'springs', 'tets', 'colors', 'counters'] as const) copy(old[key], now[key]);
    copy(old.manifolds[from.slot], now.manifolds[from.slot]);
    copy(from.solver.bodyInfo, this.solver.bodyInfo);
    this.device.queue.submit([enc.finish()]);
    this.fields.adopt(from.fields);
    this.slot = from.slot;
  }

  destroy(): void {
    for (const part of [this.broadphase, this.solver, this.stats, this.fields, this.links, this.rays, this.surfacePicker, this.buffers]) part.destroy();
    this.air?.destroy();
    this.impacts?.destroy();
  }
}
