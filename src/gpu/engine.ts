import type { SceneDesc, SolverParams } from '../scene/types.ts';
import type { GpuPhase, RenderSurface } from '../sim/types.ts';
import { WorldBuffers, type Capacities } from './buffers.ts';
import { PARAMS } from './layout.ts';
import type { ManifoldSlot } from './passes/adjacency.ts';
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

/** One set of simulation buffers with every pass bound to it. Replaced as a whole when a buffer has to grow. */
export class Engine {
  /** The manifold buffer the latest substep wrote. */
  slot: ManifoldSlot = 0;
  /** Collider count of the tree in the buffers, -1 before the first build. */
  private treeCount = -1;
  private treeCurrent = false;
  /** Looks for impacts while somebody wants to know about them. */
  impacts: ImpactPass | null = null;

  private constructor(
    readonly device: GPUDevice,
    readonly buffers: WorldBuffers,
    private readonly broadphase: Broadphase,
    private readonly narrowphase: Narrowphase,
    readonly solver: Solver,
    readonly stats: StatsPass,
    readonly fields: FieldPass,
    readonly links: LinkEditor,
    readonly rays: Raycaster,
    readonly surfacePicker: SurfacePicker,
  ) {}

  static async create(device: GPUDevice, scene: SceneDesc, caps: Capacities, params: SolverParams, surfaces: readonly RenderSurface[]): Promise<Engine> {
    const buffers = new WorldBuffers(device, scene, caps, params);
    const scan = await Scan.create(device);
    const [broadphase, narrowphase, solver, stats, fields, links, rays, surfacePicker] = await Promise.all([
      Broadphase.create(device, buffers), Narrowphase.create(device, buffers), Solver.create(device, buffers, scan), StatsPass.create(device, buffers),
      FieldPass.create(device, buffers), LinkEditor.create(device, buffers), Raycaster.create(device, buffers), SurfacePicker.create(device, buffers, surfaces),
    ]);
    return new Engine(device, buffers, broadphase, narrowphase, solver, stats, fields, links, rays, surfacePicker);
  }

  /** Records one tick of params.substeps substeps. With a timer every phase gets passes of its own, otherwise all share one. */
  encodeTick(enc: GPUCommandEncoder, params: Readonly<SolverParams>, timer: PhaseTimer | null): void {
    const { impacts } = this;
    impacts?.encodeStart(enc);
    const shared = timer ? null : enc.beginComputePass({ label: 'tick' });
    const phase = (name: GpuPhase, record: (pass: GPUComputePassEncoder) => void): void => {
      const pass = shared ?? timer!.pass(enc, name);
      record(pass);
      if (!shared) pass.end();
    };
    const { broadphase, narrowphase, solver } = this;
    for (let s = 0; s < params.substeps; s++) {
      const slot: ManifoldSlot = this.slot === 0 ? 1 : 0;
      phase('broadphase', (pass) => broadphase.encode(pass));
      phase('narrowphase', (pass) => narrowphase.encode(pass, slot));
      phase('coloring', (pass) => { solver.encodeAdjacency(pass, slot); solver.encodeColoring(pass, slot); });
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
  invalidateTree(): void { this.treeCurrent = false; }

  /** Brings the collision tree up to the present poses, for picking, traced lighting and the overlay. Cheap when it already is. */
  refreshTree(): void {
    if (this.treeCurrent) return;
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
    for (const key of ['poses', 'velocities', 'bodies', 'colliders', 'joints', 'springs', 'tets', 'colors', 'counters'] as const) copy(old[key], now[key]);
    copy(old.manifolds[from.slot], now.manifolds[from.slot]);
    copy(from.solver.bodyInfo, this.solver.bodyInfo);
    this.device.queue.submit([enc.finish()]);
    this.fields.adopt(from.fields);
    this.slot = from.slot;
  }

  destroy(): void {
    for (const part of [this.broadphase, this.solver, this.stats, this.fields, this.links, this.rays, this.surfacePicker, this.buffers]) part.destroy();
    this.impacts?.destroy();
  }
}
