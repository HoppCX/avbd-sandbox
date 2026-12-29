import type { Quat, SolverParams, Vec3 } from '../scene/types.ts';
import type { SimStats } from '../sim/types.ts';
import type { Engine } from './engine.ts';
import { bind, computeLayout, kernel, type Kernel } from './kernel.ts';
import { PARAMS } from './layout.ts';
import { mostManifolds } from './passes/dispatch.ts';
import type { RosterState } from './roster.ts';
import { wgsl } from './shader.ts';

// Word counts of wgsl/history.wgsl.
const KEPT_BODY = 9, KEPT_JOINT = 24, KEPT_SPRING = 4, KEPT_TET = 1, KEPT_MANIFOLD = 32, CONTACT_HEAD = 8;
const PLACE_BYTES = 64;
/** Places written before the first one is used again. No submit needs more than a few. */
const PLACES = 32;
const SLOT = 256;

/** A segment has this many ticks where memory is no object: few enough to run all of them again on the way back. */
const TICKS_DENSE = 8;
/** Elsewhere it has at least this many, and at most this many where that makes its start cheap enough. */
const TICKS_MIN = 16;
const TICKS_MAX = 32;
/** Room for bodies that are added while a segment is being written. */
const SPARE_BODIES = 24;
/** Half a minute at 60 Hz. Small scenes would reach minutes, and nobody drags a bar that far. */
const MOST_TICKS = 1800;
const MB = 2 ** 20;

/** A change from outside between two ticks, as it has to be repeated when the ticks after it are run again. */
export type Edit = (engine: Engine) => void;

export interface Reel { readonly rest: number; readonly speed: number }

/** What the processor remembers of a tick. */
export interface Moment {
  readonly tick: number;
  /** The uniform the tick ran with, and the parameters it was made from. */
  readonly words: Uint32Array;
  readonly params: Readonly<SolverParams>;
  /** What was done to the world between the tick before and this one. */
  readonly edits: readonly Edit[];
  readonly roster: RosterState;
  /** A copy of SceneDesc.memory. */
  readonly memory: object[] | undefined;
  /** How long the ropes and rods with a winch were at its end, and how fast they got longer. */
  readonly reels: ReadonlyMap<number, Reel>;
  /** What was measured at its end, once that is known, and where the bodies were that the camera watches. */
  stats: SimStats | null;
  watched: ReadonlyMap<number, Vec3> | null;
  turns: ReadonlyMap<number, Quat> | null;
}

interface Segment {
  readonly buffer: GPUBuffer;
  /** Tick of the first record, which is also that of the solver's state. */
  readonly first: number;
  readonly bodies: number;
  readonly joints: number;
  readonly springs: number;
  readonly manifolds: number;
  /** Words before the first record, and per record. */
  readonly head: number;
  readonly stride: number;
  /** Records that fit. */
  readonly room: number;
  readonly moments: Moment[];
  groups: { engine: Engine; bodies: GPUBindGroup; links: GPUBindGroup; contacts: readonly [GPUBindGroup, GPUBindGroup] } | null;
}

type Shape = Pick<Segment, 'bodies' | 'joints' | 'springs' | 'manifolds' | 'head' | 'stride'>;

const KERNELS = {
  keepBodies: ['history_bodies', 'keep'], restoreBodies: ['history_bodies', 'restore'], stepBack: ['history_bodies', 'stepBack'],
  keepBroken: ['history_links', 'keepBroken'], restoreBroken: ['history_links', 'restoreBroken'],
  keepSolver: ['history_links', 'keepSolver'], restoreSolver: ['history_links', 'restoreSolver'],
  keepContacts: ['history_contacts', 'keep'], restoreContacts: ['history_contacts', 'restore'],
} as const;
type Kernels = Record<keyof typeof KERNELS, Kernel>;

function layoutsOf(device: GPUDevice) {
  return {
    history_bodies: computeLayout(device, 'history.bodies', ['uniform-dynamic', 'rw', 'rw', 'rw', 'rw', 'rw']),
    history_links: computeLayout(device, 'history.links', ['uniform-dynamic', 'rw', 'rw', 'rw', 'rw']),
    history_contacts: computeLayout(device, 'history.contacts', ['uniform-dynamic', 'rw', 'rw', 'rw', 'read', 'read', 'uniform']),
  };
}

/** Shorter side of the screen in CSS pixels below which it is that of a phone. */
const PHONE = 600;

/** How much graphics memory the past may take. Phones and small adapters share it with everything else, and a phone ends pages that want too much. */
export function historyBudget(device: GPUDevice, screen: { width: number; height: number } | undefined = globalThis.screen): number {
  const phone = screen !== undefined && Math.min(screen.width, screen.height) < PHONE;
  return device.limits.maxBufferSize >= 1024 * MB && !phone ? 256 * MB : 96 * MB;
}

/**
 * Ticks per segment for so many words of solver state at its start and so many per tick. The fewer, the closer a world comes to what it did before
 * when it goes on from the past. So it is as few as still leave room for the whole half minute, and where nothing does, as many as it takes for the
 * state not to weigh more than the motion.
 */
export function segmentTicks(head: number, stride: number, budget: number): number {
  const share = budget / 4 / MOST_TICKS - stride, dense = share > 0 ? Math.max(TICKS_DENSE, Math.ceil(head / share)) : Infinity;
  return Math.min(dense, TICKS_MAX, Math.max(TICKS_MIN, Math.ceil(head / stride)));
}

/**
 * The last seconds of a world. Every tick leaves behind where the bodies were, how they moved and which links were broken (36 bytes a body, one
 * bit a link), which is all it takes to show it again. Every 8 to 32 ticks a new segment begins with the multipliers, stiffness and contacts as well,
 * from which the solver can go on; GpuWorld runs the few ticks between there and the moment it is taken back to a second time.
 *
 * Segments are buffers of their own, made while the world runs and used again in turn once the memory granted is full. A buffer is only used
 * after the device has confirmed it: a submit that touched one for which there was no memory would be lost as a whole, the tick included. If the
 * confirmation is late, the oldest segment gives up its buffer instead.
 */
export class History {
  private readonly segments: Segment[] = [];
  private spare: GPUBuffer | null = null;
  private allocating = false;
  private destroyed = false;
  private readonly places: GPUBuffer;
  private nextPlace = 0;

  private constructor(private readonly device: GPUDevice, private readonly kernels: Kernels, private budget: number) {
    this.places = device.createBuffer({ label: 'history.places', size: PLACES * SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  static create(device: GPUDevice, planes: number, budget = historyBudget(device)): History {
    const layouts = layoutsOf(device);
    const kernels = Object.entries(KERNELS).map(([name, [module, entryPoint]]) =>
      [name, kernel(device, { label: `history.${name}`, code: wgsl(module), entryPoint, layouts: [layouts[module]], defines: { PLANES: planes } })] as const);
    return new History(device, Object.fromEntries(kernels) as Kernels, budget);
  }

  needs(): Kernel[] { return Object.values(this.kernels); }

  /** Oldest and latest tick on record; the second is less than the first when there is none. */
  get first(): number { return this.segments[0]?.first ?? 0; }
  get last(): number {
    const latest = this.segments.at(-1);
    return latest ? latest.first + latest.moments.length - 1 : -1;
  }

  /** Bytes in use. */
  get size(): number { return this.segments.reduce((sum, s) => sum + s.buffer.size, 0); }

  moment(tick: number): Moment | null {
    const s = this.segmentOf(tick);
    return s ? s.moments[tick - s.first]! : null;
  }

  /** The tick at the start of the segment that holds this one. */
  start(tick: number): number { return this.segmentOf(tick)?.first ?? tick; }

  // --------------------------------------------------------------------------------------------------------------- writing

  /**
   * Records the state the engine is in after the tick that `enc` holds. Without any buffer to put it in, all that came before is given up:
   * the history has no gaps.
   */
  record(enc: GPUCommandEncoder, engine: Engine, moment: Moment): void {
    const u = engine.buffers.paramWords.u;
    let segment = this.segments.at(-1);
    const fits = segment && segment.moments.length < segment.room && u[PARAMS.bodyCount]! <= segment.bodies
      && u[PARAMS.jointCount] === segment.joints && u[PARAMS.springCount] === segment.springs;
    if (!fits || moment.tick !== this.last + 1) {
      if (moment.tick !== this.last + 1) this.clear();
      segment = this.open(engine, moment);
      if (!segment) {
        this.clear();
        void this.prepare(engine, moment);
        return;
      }
    }
    segment!.moments.push(moment);
    this.encode(enc, engine, moment.tick, moment.tick === segment!.first ? ['keepBodies', 'keepBroken', 'keepSolver', 'keepContacts'] : ['keepBodies', 'keepBroken'], 0);
    if (this.segments.length > 1 && moment.tick - this.segments[1]!.first >= MOST_TICKS) this.discard(this.segments.shift()!);
    void this.prepare(engine, moment);
  }

  /** Forgets all ticks after this one. */
  truncate(tick: number): void {
    while (this.segments.length > 0 && this.segments.at(-1)!.first > tick) this.discard(this.segments.pop()!);
    const latest = this.segments.at(-1);
    if (latest) latest.moments.length = Math.min(latest.moments.length, tick - latest.first + 1);
  }

  clear(): void { for (const s of this.segments.splice(0)) this.discard(s); }

  destroy(): void {
    this.destroyed = true;
    this.clear();
    this.spare?.destroy();
    this.places.destroy();
  }

  // --------------------------------------------------------------------------------------------------------------- reading

  /**
   * Puts bodies and broken links back as they were after a tick. A body that was not there then stays where it is, and is dead. `previous`, if not
   * negative, is the share of the present velocity in the velocity of the substep before; see wgsl/history_bodies.wgsl.
   */
  restore(enc: GPUCommandEncoder, engine: Engine, tick: number, previous = -1): void {
    this.encode(enc, engine, tick, ['restoreBodies', 'restoreBroken'], 0, previous);
  }

  /** Multipliers, stiffness and contacts at the start of a segment, whose bodies have just been restored. `dt` is the length of a substep. */
  restoreSolver(enc: GPUCommandEncoder, engine: Engine, tick: number, dt: number): void {
    this.encode(enc, engine, tick, ['stepBack', 'restoreSolver', 'restoreContacts'], dt);
  }

  // -------------------------------------------------------------------------------------------------------------- internal

  private segmentOf(tick: number): Segment | undefined {
    return this.segments.findLast((s) => s.first <= tick && tick < s.first + s.moments.length);
  }

  private encode(enc: GPUCommandEncoder, engine: Engine, tick: number, jobs: readonly (keyof Kernels)[], dt: number, previous = -1): void {
    const s = this.segmentOf(tick)!, groups = this.groupsOf(s, engine), { slot } = engine;
    const tets = engine.buffers.paramWords.u[PARAMS.tetCount]!;
    const springs = s.joints * KEPT_JOINT, tetsAt = springs + s.springs * KEPT_SPRING, bodies = Math.min(s.bodies, engine.buffers.caps.bodies);
    const words = new ArrayBuffer(PLACE_BYTES);
    new Uint32Array(words).set([
      s.head + (tick - s.first) * s.stride, 0, springs, tetsAt, tetsAt + tets * KEPT_TET, bodies, s.joints, s.springs, tets, s.manifolds,
      s.bodies * KEPT_BODY, s.bodies * KEPT_BODY + Math.ceil(s.joints / 32),
    ]);
    new Float32Array(words).set([dt, previous], 12);
    const offset = this.nextPlace * SLOT;
    this.nextPlace = (this.nextPlace + 1) % PLACES;
    this.device.queue.writeBuffer(this.places, offset, words);

    const links = Math.max(s.joints, s.springs);
    const invocations: Record<keyof Kernels, number> = {
      keepBodies: bodies, restoreBodies: bodies, stepBack: bodies, keepBroken: Math.ceil(links / 32), restoreBroken: links,
      keepSolver: Math.max(links, tets), restoreSolver: Math.max(links, tets), keepContacts: Math.max(1, s.manifolds), restoreContacts: Math.max(1, s.manifolds),
    };
    const pass = enc.beginComputePass({ label: 'history' });
    for (const job of jobs) {
      if (invocations[job] === 0) continue;
      const module = KERNELS[job][0];
      pass.setPipeline(this.kernels[job].pipeline);
      pass.setBindGroup(0, module === 'history_bodies' ? groups.bodies : module === 'history_links' ? groups.links : groups.contacts[slot], [offset]);
      pass.dispatchWorkgroups(Math.ceil(invocations[job] / 64));
    }
    pass.end();
  }

  private groupsOf(s: Segment, engine: Engine): NonNullable<Segment['groups']> {
    if (s.groups?.engine === engine) return s.groups;
    const { device } = this, b = engine.buffers, layouts = layoutsOf(device), place = { buffer: this.places, size: PLACE_BYTES };
    const contacts = (slot: 0 | 1): GPUBindGroup =>
      bind(device, layouts.history_contacts, [place, s.buffer, b.manifolds[slot], b.counters, b.bodies, b.colliders, b.planes], 'history.contacts');
    return (s.groups = {
      engine,
      bodies: bind(device, layouts.history_bodies, [place, s.buffer, b.poses, b.velocities, b.bodies, engine.solver.bodyInfo], 'history.bodies'),
      links: bind(device, layouts.history_links, [place, s.buffer, b.joints, b.springs, b.tets], 'history.links'),
      contacts: [contacts(0), contacts(1)],
    });
  }

  /** What a segment has to hold, `first` before the first tick, when nothing touches yet. The number of contacts is only known from the last measurement. */
  private shape(engine: Engine, moment: Moment, first: boolean): Shape {
    const { caps, paramWords: { u } } = engine.buffers;
    const bodies = Math.min(caps.bodies, u[PARAMS.bodyCount]! + SPARE_BODIES), joints = u[PARAMS.jointCount]!, springs = u[PARAMS.springCount]!;
    const seen = this.latestStats(moment)?.manifolds;
    const guess = first ? 0 : seen === undefined ? 7 * u[PARAMS.colliderCount]! : Math.ceil(seen * 1.25) + 128;
    const manifolds = Math.min(guess, mostManifolds(engine.buffers));
    return {
      bodies, joints, springs, manifolds,
      head: joints * KEPT_JOINT + springs * KEPT_SPRING + u[PARAMS.tetCount]! * KEPT_TET + CONTACT_HEAD + manifolds * KEPT_MANIFOLD,
      stride: bodies * KEPT_BODY + Math.ceil(joints / 32) + Math.ceil(springs / 32),
    };
  }

  private latestStats(moment: Moment): SimStats | null {
    if (moment.stats) return moment.stats;
    for (let t = this.last; t >= this.first; t--) {
      const { stats } = this.moment(t)!;
      if (stats) return stats;
    }
    return null;
  }

  private open(engine: Engine, moment: Moment): Segment | undefined {
    const shape = this.shape(engine, moment, moment.tick === 0), most = segmentTicks(shape.head, shape.stride, this.budget);
    const roomIn = (buffer: GPUBuffer): number => Math.min(most, Math.floor((buffer.size / 4 - shape.head) / shape.stride));
    let buffer = this.spare;
    if (buffer && roomIn(buffer) >= 1) this.spare = null;
    else {
      // A few ticks from long ago are a small loss. The segment before this one has to stay, or there would be no history at all.
      buffer = this.segments.length > 1 && roomIn(this.segments[0]!.buffer) >= 1 ? this.segments.shift()!.buffer : null;
    }
    if (!buffer) return undefined;
    const segment: Segment = { ...shape, buffer, first: moment.tick, room: roomIn(buffer), moments: [], groups: null };
    this.segments.push(segment);
    return segment;
  }

  /**
   * Sees to it that the next segment has a buffer: that of the oldest one when the memory granted is used up, otherwise a new one. It may be needed
   * at any time, because a new link or a crowd of new bodies ends a segment early.
   */
  async prepare(engine: Engine, moment: Moment): Promise<void> {
    if (this.allocating || this.budget === 0) return;
    // Only a history that begins with the world begins without contacts. Most begin later, when their kernels have been compiled.
    const { head, stride } = this.shape(engine, moment, moment.tick === 0 && this.last < 0);
    const need = (head + stride * segmentTicks(head, stride, this.budget)) * 4;
    const { maxStorageBufferBindingSize: largest } = this.device.limits;
    if (this.spare && this.spare.size >= Math.min(Math.max(need * 0.75, (head + TICKS_DENSE * stride) * 4), largest)) return;
    // One that is too small still serves until there is a better one.
    let found = false;
    while (this.segments.length > 1 && this.size + need > this.budget) {
      const { buffer } = this.segments.shift()!;
      if (!found && buffer.size >= need && buffer.size < need * 1.5) {
        found = true;
        this.keepSpare(buffer);
      } else buffer.destroy();
    }
    if (!found) await this.allocate(Math.min(need * 1.1, largest));
  }

  /** Makes a buffer without risking anything: it is there once the device has said so. */
  private async allocate(bytes: number): Promise<void> {
    this.allocating = true;
    this.device.pushErrorScope('out-of-memory');
    const buffer = this.device.createBuffer({ label: 'history', size: Math.ceil(bytes / 256) * 256, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const failure = await this.device.popErrorScope().catch(() => null);
    this.allocating = false;
    if (failure) this.budget = this.size;   // from now on the oldest segment makes room; without any, there is no history
    if (failure || this.destroyed) buffer.destroy();
    else this.keepSpare(buffer);
  }

  private keepSpare(buffer: GPUBuffer): void {
    this.spare?.destroy();
    this.spare = buffer;
  }

  private discard(s: Segment): void {
    if (this.spare) s.buffer.destroy();
    else this.spare = s.buffer;
  }
}
