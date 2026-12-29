// Two worlds that live through the same: every tick, every hand laid on one and every script acts on both. To everybody else they are one world,
// the first, and only the renderer and the readouts know of the second.
import type { MaterialDesc, Quat, SolverParams, SpawnSpec, Vec3 } from '../scene/types.ts';
import type { FieldEvent, Held, Impact, LinkKind, Mark, Part, Past, PickHit, RenderWorld, SimStats, SimWorld, Snapshot } from '../sim/types.ts';
import { NO_READINGS, Peak, errorKind, errorOf, rivalParams, type ErrorKind, type Readings, type Rival } from './compare.ts';

const POSE_BYTES = 32;
/** Ticks between two measurements of how far the worlds have come apart. */
const MEASURE_EVERY = 6;

/** 0 is the first world, on the left of the divider, 1 the second. */
export type Side = 0 | 1;

export class TwinWorld implements SimWorld {
  readonly scene: SimWorld['scene'];
  /** Metres between a body and its twin, on average. Null until it has been measured. */
  apart: number | null = null;
  readonly past?: Past;
  private ticks = 0;
  /** The side somebody has pointed at last, and the one on which the hand is holding on. */
  private aim: Side = 0;
  private hand: Side = 0;
  private readonly drift: Drift;
  private readonly kind: ErrorKind | null;
  private readonly peaks = [new Peak(), new Peak()] as const;

  /** `sideOf` tells on which side of the divider a ray from the eye lies: people take hold of what they see. */
  constructor(device: GPUDevice, readonly first: SimWorld, readonly second: SimWorld, readonly rival: Rival, private readonly sideOf: (direction: Vec3) => Side) {
    this.scene = first.scene;
    this.drift = new Drift(device, first, second);
    this.kind = errorKind(first.scene);
    if (first.past && second.past) this.past = new TwinPast(first.past, second.past);
    this.setParams({});
  }

  get ready(): Promise<void> { return Promise.all([this.first.ready, this.second.ready]).then(() => {}); }
  get progress(): number { return Math.min(this.first.progress, this.second.progress); }
  get render(): RenderWorld { return this.first.render; }
  get params(): Readonly<SolverParams> { return this.first.params; }
  get bodyCount(): number { return this.first.bodyCount; }
  get stats(): SimStats { return this.first.stats; }
  /** What both cost together. */
  get tickMs(): number | null { return this.first.tickMs != null && this.second.tickMs != null ? this.first.tickMs + this.second.tickMs : null; }
  get watched(): ReadonlyMap<number, Vec3> { return this.first.watched ?? new Map(); }
  /** Neither goes ahead of the other. */
  get pending(): boolean { return Boolean(this.first.pending || this.second.pending); }
  /** Of the world in which it was taken hold of. */
  get held(): Held | null { return (this.hand === 0 ? this.first : this.second).held ?? null; }

  /** How wrong each of the two is, and how far they have come apart. */
  read(): Readings {
    const { kind, peaks: [left, right] } = this;
    if (this.first.stats.tick === 0) return { ...NO_READINGS, kind };
    if (kind) {
      const { dt } = this.params;
      left.push(this.first.stats.tick * dt, errorOf(this.first.stats, kind));
      right.push(this.second.stats.tick * dt, errorOf(this.second.stats, kind));
    }
    return { kind, errors: kind ? [left.value ?? 0, right.value ?? 0] : null, apart: this.apart };
  }

  /** What makes the second world different stays as it is, whatever is changed in the first. */
  setParams(patch: Partial<SolverParams>): void {
    this.first.setParams(patch);
    this.second.setParams(rivalParams(this.first.params, this.rival));
  }

  step(): void {
    if (this.pending) return;
    this.both((w) => w.step());
    if (++this.ticks % MEASURE_EVERY === 0) void this.drift.measure().then((metres) => { if (metres !== null) this.apart = metres; });
  }

  get watchedTurns(): ReadonlyMap<number, Quat> { return this.first.watchedTurns ?? new Map(); }

  pick(origin: Vec3, direction: Vec3, except?: number, from?: number): Promise<PickHit | null> {
    // Not the eye asks but a machine, and what it takes hold of it holds in both worlds.
    if (from !== undefined) return this.first.pick(origin, direction, except, from);
    this.aim = this.sideOf(direction);
    return (this.aim === 0 ? this.first : this.second).pick(origin, direction, except);
  }

  grab(body: number, local: Vec3, target: Vec3): boolean {
    this.hand = this.aim;
    return this.both((w) => w.grab(body, local, target));
  }
  moveGrab(target: Vec3): void { this.both((w) => w.moveGrab(target)); }
  releaseGrab(): void { this.both((w) => w.releaseGrab()); }
  turnGrab(rotation: Quat | null): void { this.both((w) => w.turnGrab?.(rotation)); }
  spawn(spec: SpawnSpec): number { return this.both((w) => w.spawn(spec)); }
  addMaterial(material: MaterialDesc): number { return this.both((w) => w.addMaterial(material)); }
  remove(body: number): void { this.both((w) => w.remove(body)); }
  field(event: FieldEvent): void { this.both((w) => w.field(event)); }
  cut(a: Vec3, b: Vec3, c: Vec3): void { this.both((w) => w.cut(a, b, c)); }
  link(a: PickHit, b: PickHit | null, kind: LinkKind, strength?: number): number { return this.both((w) => w.link(a, b, kind, strength)); }
  unlink(joint: number): void { this.both((w) => w.unlink?.(joint)); }
  isLinked(joint: number): boolean { return this.first.isLinked?.(joint) ?? false; }
  part(collider: number): Part | null { return this.first.part?.(collider) ?? null; }
  async move(body: number, pos: Vec3, rot: Quat): Promise<void> { await Promise.all([this.first.move?.(body, pos, rot), this.second.move?.(body, pos, rot)]); }
  setMotorSpeed(joint: number, speed: number): void { this.both((w) => w.setMotorSpeed(joint, speed)); }
  setReelSpeed(spring: number, speed: number): void { this.both((w) => w.setReelSpeed?.(spring, speed)); }
  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void { this.both((w) => w.setBodyVelocity(body, linVel, angVel)); }
  /** One hears the first world, and sees both. */
  watchImpacts(wanted: { picture: boolean; report: boolean }): void {
    this.first.watchImpacts?.(wanted);
    this.second.watchImpacts?.({ ...wanted, report: false });
  }
  takeImpacts(): readonly Impact[] { return this.first.takeImpacts?.() ?? []; }
  refreshTree(): void { this.both((w) => w.refreshTree?.()); }

  /** What is saved is the world on the left. */
  snapshot(): Promise<Snapshot | null> { return this.first.snapshot?.() ?? Promise.resolve(null); }
  readState(): Promise<{ poses: Float32Array; velocities: Float32Array }> { return this.first.readState(); }

  destroy(): void {
    this.separate().destroy();
  }

  /** Ends the comparison. The first world is handed back and lives on. */
  separate(): SimWorld {
    this.drift.destroy();
    this.second.destroy();
    return this.first;
  }

  /** The answer is that of the first world. Slots are handed out in the order of the calls, so that a body has the same number in both. */
  private both<T>(act: (world: SimWorld) => T): T {
    const answer = act(this.first);
    act(this.second);
    return answer;
  }
}

interface TwinMark extends Mark { readonly of: readonly [Mark, Mark] }

/** The past of both, as far back as both remember. If the memory was enough for that of one only, there is none: one must not go back without the other. */
export class TwinPast implements Past {
  constructor(private readonly a: Past, private readonly b: Past) {}

  get first(): number { return Math.max(this.a.first, this.b.first); }
  get last(): number { return Math.min(this.a.last, this.b.last); }
  get at(): number | null { return this.a.at; }
  get alpha(): number { return this.a.alpha; }
  show(at: number): void {
    if (this.last < this.first) return;
    this.a.show(at);
    this.b.show(at);
  }
  resume(): number {
    this.b.resume();
    return this.a.resume();
  }
  mark(): TwinMark {
    const of = [this.a.mark(), this.b.mark()] as const;
    return { tick: of[0].tick, of };
  }
  holds(mark: Mark): boolean {
    // A mark of the time before the comparison means nothing here.
    return 'of' in mark && this.a.holds((mark as TwinMark).of[0]) && this.b.holds((mark as TwinMark).of[1]);
  }
  revert(mark: Mark): boolean {
    if (!this.holds(mark)) return false;
    const [a, b] = (mark as TwinMark).of;
    return this.a.revert(a) && this.b.revert(b);
  }
}

/** Compares the poses of the two worlds. Both are copied in one go, so they belong to the same tick. */
class Drift {
  private readonly buffer: GPUBuffer | null;
  private readonly moving: readonly number[];
  private readonly bytes: number;
  private busy = false;
  private gone = false;

  constructor(private readonly device: GPUDevice, private readonly a: SimWorld, private readonly b: SimWorld) {
    this.moving = a.scene.bodies.flatMap((d, i) => (d.motion === 'dynamic' ? [i] : []));
    this.bytes = a.scene.bodies.length * POSE_BYTES;
    this.buffer = this.moving.length === 0 ? null
      : device.createBuffer({ label: 'drift', size: 2 * this.bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  }

  /** Null when the previous answer is still on its way, or nothing can move. */
  async measure(): Promise<number | null> {
    const { buffer, bytes } = this;
    if (!buffer || this.busy || this.gone) return null;
    this.busy = true;
    const enc = this.device.createCommandEncoder({ label: 'drift' });
    enc.copyBufferToBuffer(this.a.render.posesCurr, 0, buffer, 0, bytes);
    enc.copyBufferToBuffer(this.b.render.posesCurr, 0, buffer, bytes, bytes);
    this.device.queue.submit([enc.finish()]);
    try {
      await buffer.mapAsync(GPUMapMode.READ);
    } catch {
      return null; // destroyed meanwhile
    }
    const mean = meanDistance(new Float32Array(buffer.getMappedRange()), this.moving);
    buffer.unmap();
    this.busy = false;
    return mean;
  }

  destroy(): void {
    this.gone = true;
    this.buffer?.destroy();
  }
}

/** `poses`: those of one world, then those of the other. Bodies that have left for infinity do not count. */
export function meanDistance(poses: Float32Array, bodies: readonly number[]): number {
  const words = POSE_BYTES / 4, other = poses.length / 2;
  let sum = 0, count = 0;
  for (const i of bodies) {
    const a = i * words, b = other + a;
    const d = Math.hypot(poses[a]! - poses[b]!, poses[a + 1]! - poses[b + 1]!, poses[a + 2]! - poses[b + 2]!);
    if (!Number.isFinite(d)) continue;
    sum += d;
    count++;
  }
  return count > 0 ? sum / count : 0;
}
