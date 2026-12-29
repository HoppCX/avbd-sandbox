import { groundHeight } from '../scene/ground.ts';
import { solidProperties } from '../scene/builder.ts';
import type { BodyDesc, ColliderDesc, JointDesc, MaterialDesc, Quat, SceneDesc, SolverParams, SpawnSpec, SpringDesc, SurfaceDesc, Vec3 } from '../scene/types.ts';
import { watchedBodies } from '../scene/shots.ts';
import { DEFAULT_PARAMS, MOST_WIND } from '../sim/defaults.ts';
import { matterCode, matterOf, mattersOf, type BodyMatter } from '../sim/matter.ts';
import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';
import type { FieldEvent, GpuPhase, Held, Impact, ImpactSide, LinkKind, Mark, Part, Past, PickHit, RenderSurface, RenderWorld, SimStats, SimWorld, Snapshot } from '../sim/types.ts';
import { growCapacities, hullBase, nextPow4, planCapacities, type Capacities } from './buffers.ts';
import { areCompiled, compileNow } from './compile.ts';
import type { GpuContext } from './device.ts';
import { Engine } from './engine.ts';
import { History, type Edit, type Moment, type Reel } from './history.ts';
import { lateShaders, readBuffer, type Kernel } from './kernel.ts';
import {
  BF, BODY, BODY_WORDS, CNT, COLLIDER, COLLIDER_WORDS, JOINT, JOINT_WORDS, NONE, PARAMS, POSE_WORDS, SPRING, SPRING_WORDS, VELOCITY_WORDS, Words,
  adoptParams, bodyFlags, boundingRadius, isParticle, packBody, packCollider, packJoint, packParams, packPose, packSpring, packVelocity,
} from './layout.ts';
import { HullTable } from './hulls.ts';
import { HoldProbe } from './passes/hold.ts';
import { IMPACT_CAPACITY, ImpactPass, type RawImpact } from './passes/impacts.ts';
import { PhaseTimer } from './passes/phase-timer.ts';
import { SpanTimer } from './span-timer.ts';
import type { Measurement } from './passes/stats.ts';
import { MATERIAL_WORDS, VISUAL_WORDS, packMaterial, packVisual, uploadSurface } from './render-data.ts';
import { Roster, type RosterState, type Spawned } from './roster.ts';
import { takeSnapshot } from './snapshot.ts';

/** Materials added while running: the tools use a handful, scripts perhaps a few more. */
const SPARE_MATERIALS = 128;
/** Ticks between measurements, and between those that also time the phases unless told otherwise. */
const STATS_EVERY = 2;
const TIMING_EVERY = 16;
/** Colours recorded beyond the largest of the latest counts, so that a few new contacts do not push bodies into the Jacobi bucket. */
const COLOR_SLACK = 2;
const COLOR_MEMORY = 8;
/** Browsers round timestamps to 0.1 ms, longer than one sweep over a small scene. The mean over this many timed ticks is right all the same. */
const TIMING_MEMORY = 12;
const GRAB_FREQUENCY = 5; // Hz
/** Impacts kept for whoever forgot to take them. */
const MOST_IMPACTS = 1024;
/** In place of a rotation: the grabbed body swings freely. */
const SWINGING = 2;

/**
 * Ticks that are run a second time when the world is taken back to an earlier moment. The history has the solver's multipliers and stiffness only at
 * the start of a segment. Each of these ticks begins where the original one did, so only the forces are found again; they do not drift.
 */
const REHEARSAL = 10;

interface WorldMark extends Mark { readonly edits: number; readonly roster: RosterState }

/** The body that links to thin air hang from. It has no collider and sits at the origin. */
const WORLD_BODY: BodyDesc = {
  pos: [0, 0, 0], rot: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], motion: 'static', mass: 0, inertia: [0, 0, 0], gravityScale: 1,
};

/** Kernels that take several times as long to compile as the others. If one of them came last, all would wait for it alone. */
const LONG = ['narrowphase.round', 'narrowphase.box', 'primal', 'dual.dualJoints', 'dual.contacts', 'sort.small'];
/** What compiling them takes, in units of an ordinary one. */
const effort = (list: readonly Kernel[]): number => list.reduce((sum, k) => sum + (LONG.includes(k.label) ? 6 : 1), 0);
const longestFirst = (list: readonly Kernel[]): Kernel[] => [...list.filter((k) => LONG.includes(k.label)), ...list.filter((k) => !LONG.includes(k.label))];

/** AVBD on the GPU. State lives in GPU buffers; the CPU keeps descriptions (masses, links) but never positions. */
export class GpuWorld implements SimWorld {
  readonly scene: SceneDesc;
  readonly render: RenderWorld;
  watched: ReadonlyMap<number, Vec3> = new Map();
  watchedTurns: ReadonlyMap<number, Quat> = new Map();
  held: Held | null = null;
  private readonly device: GPUDevice;
  /** Bodies the camera wants to know about. */
  private readonly followed: readonly number[];
  private readonly timer: PhaseTimer | null;
  private readonly holdProbe: HoldProbe;
  /** Mass of all that hangs on the grabbed body. */
  private heldMass = 0;
  private readonly span: SpanTimer | null;
  private readonly posesPrev: GPUBuffer;
  private readonly posesCurr: GPUBuffer;
  private readonly visuals: GPUBuffer;
  private readonly materials: GPUBuffer;
  private readonly surfaces: readonly RenderSurface[];
  private readonly surfaceDescs: readonly SurfaceDesc[];
  private readonly materialSlots = new Map<string, number>();
  private materialCount: number;
  private generation = 1;

  private readonly roster: Roster;
  private readonly history: History;
  private readonly motorSpeeds = new Map<number, number>();
  /** Winches, by spring. The GPU counts their ropes on in every substep; this is the same sum. Replaced, never changed. */
  private reels: ReadonlyMap<number, Reel> = new Map();
  /** Colliders of the scene without its planes, as picks count them, and what has been asked about them. */
  private solids: ColliderDesc[] | null = null;
  private readonly parts = new Map<number, Part>();
  /** Changes since the last tick. */
  private edits: Edit[] = [];
  /** The moment of the past on show: its place in time, and the tick at whose end the buffers are. */
  private shown: { at: number; tick: number } | null = null;
  /** The present had edits that no tick has seen yet when the past came on show. They belong to it if it comes to that. */
  private unfinished: WorldMark | null = null;
  /** Counts the returns to the past. Answers of the GPU to questions asked before the latest one are void. */
  private returns = 0;
  /** Those that can still be reached. */
  private marks: WorldMark[] = [];

  /** What every body is made of, here and, as words of wgsl/impact.wgsl, on the GPU. */
  private readonly matters: BodyMatter[];
  private readonly matterWords: GPUBuffer;
  /** The hulls of the scene and behind them those of bodies made at run time, and what the renderer sees of them. */
  private readonly hullTable: HullTable;
  private readonly sceneHulls: number;
  /** By spawn slot: the hull that its collider points to at the moment. */
  private readonly slotHulls: (readonly Vec3[] | undefined)[] = [];
  private readonly hulls: GPUBuffer;
  /** Radius of a sphere around every body. */
  private readonly sizes: number[];
  onTick: ((enc: GPUCommandEncoder) => void) | null = null;
  private watching = { picture: false, report: false };
  private heard: Impact[] = [];

  private solverParams: SolverParams;
  private paramsDirty = false;
  /** A script has a say in the wind. */
  private windy = false;
  private readonly recentColors: number[] = [];
  private timings = 0;
  /** Ticks between those that also time the phases. */
  timingEvery = TIMING_EVERY;
  private tick = 0;
  private latest: SimStats;
  private growing = false;
  private full = false;
  private destroyed = false;
  /** Changes that wait for their kernels, in the order they were asked for. */
  private readonly waiting: { needs: readonly Kernel[]; act: Edit }[] = [];
  /** Kernels that the first tick needs. */
  private readonly opening: readonly Kernel[];
  readonly ready: Promise<void>;
  /** The first buffer of the history is there, or there is no memory for one. */
  readonly remembers: Promise<void>;

  /** A world that can be drawn, looked at and edited, but only starts to move when `ready` resolves: its solver is still being compiled. */
  static async open(gpu: GpuContext, scene: SceneDesc, params: Partial<SolverParams> = {}, planned: Partial<Capacities> = {}): Promise<GpuWorld> {
    const { device } = gpu;
    const all: SolverParams = { ...DEFAULT_PARAMS, ...scene.params, ...params };
    const extended: SceneDesc = { ...scene, bodies: [...scene.bodies, WORLD_BODY] };
    const surfaces = scene.surfaces.map((s) => uploadSurface(device, s));
    const caps: Capacities = { ...planCapacities(extended, bindingLimit(device)), ...planned };
    const engine = await allocate(device, () => {
      const made = new Engine(device, extended, caps, all, surfaces);
      // Before something from the background gets the free lane while the device is asked whether the memory sufficed.
      void compileNow(longestFirst(made.tickNeeds())).catch(() => {});
      return made;
    });
    if (!engine) {
      surfaces.forEach(destroySurface);
      throw new Error('The graphics device does not have enough memory for this scene.');
    }
    return new GpuWorld(gpu, scene, extended, all, engine, surfaces);
  }

  /** A world that is ready. `planned` overrides the estimated buffer sizes; buffers that turn out too small grow while running. */
  static async create(gpu: GpuContext, scene: SceneDesc, params: Partial<SolverParams> = {}, planned: Partial<Capacities> = {}): Promise<GpuWorld> {
    const world = await GpuWorld.open(gpu, scene, params, planned);
    // Nobody who waits this long wants to wait again later.
    await Promise.all([world.ready, compileNow([...world.engine.pickNeeds(), ...world.engine.stats.needs(), ...world.engine.links.needs(), ...world.history.needs()])]);
    await world.remembers;
    return world;
  }

  private constructor(gpu: GpuContext, scene: SceneDesc, private readonly extended: SceneDesc, params: SolverParams, private engine: Engine, surfaces: readonly RenderSurface[]) {
    const { device } = gpu;
    this.device = device;
    this.scene = scene;
    this.solverParams = params;
    this.followed = watchedBodies(scene);
    this.surfaces = surfaces;
    this.surfaceDescs = scene.surfaces;
    this.history = History.create(device, engine.buffers.caps.planes);
    this.holdProbe = new HoldProbe(device);
    this.timer = gpu.timestamps ? new PhaseTimer(device) : null;
    const { caps, packed } = engine.buffers, spare = caps.bodies - extended.bodies.length;
    this.roster = new Roster(scene, extended, packed.colliderCount, spare, packed.liveTets);
    this.span = gpu.timestamps ? new SpanTimer(device, 'tick time') : null;

    const make = (label: string, words: number): GPUBuffer => device.createBuffer({
      label, size: Math.max(16, words * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.posesPrev = make('posesPrev', caps.bodies * POSE_WORDS);
    this.posesCurr = make('posesCurr', caps.bodies * POSE_WORDS);
    for (const b of [this.posesPrev, this.posesCurr]) device.queue.writeBuffer(b, 0, packed.poses.f);

    const visualCount = scene.visuals.length;
    const visuals = new Words(Math.max(1, visualCount) * VISUAL_WORDS);
    this.hullTable = packed.hulls;
    this.sceneHulls = packed.hulls.size;
    this.hulls = make('hulls', caps.hulls * 4);
    if (packed.hulls.size > 0) device.queue.writeBuffer(this.hulls, 0, packed.hulls.data());
    scene.visuals.forEach((v, i) => packVisual(visuals, i * VISUAL_WORDS, v, v.shape.type === 'hull' ? packed.hulls.add(v.shape.points) : 0));
    this.visuals = make('visuals', (visualCount + spare) * VISUAL_WORDS);
    if (visualCount > 0) device.queue.writeBuffer(this.visuals, 0, visuals.f);

    this.materialCount = Math.max(1, scene.materials.length);
    const materials = new Words(this.materialCount * MATERIAL_WORDS);
    if (scene.materials.length === 0) packMaterial(materials, 0, { color: [0.7, 0.7, 0.7] });
    scene.materials.forEach((m, i) => { packMaterial(materials, i * MATERIAL_WORDS, m); this.materialSlots.set(JSON.stringify(m), i); });
    this.materials = make('materials', (this.materialCount + SPARE_MATERIALS) * MATERIAL_WORDS);
    device.queue.writeBuffer(this.materials, 0, materials.f);

    this.matters = mattersOf(extended);
    this.sizes = extended.bodies.map(() => 0);
    for (const c of scene.colliders) {
      if (c.shape.type !== 'plane') this.sizes[c.body] = Math.max(this.sizes[c.body]!, Math.hypot(...c.pos) + boundingRadius(c));
    }
    this.matterWords = make('matters', caps.bodies);
    device.queue.writeBuffer(this.matterWords, 0, Uint32Array.from(this.matters, matterWord));

    this.latest = {
      tick: 0, bodies: this.roster.live, manifolds: 0, contacts: 0, pairs: 0, colors: 0, jacobiBodies: 0, overflow: false, maxPenetration: 0,
      maxJointError: 0, meanJointError: 0, kineticEnergy: 0, brokenJoints: 0, gpu: null,
    };
    this.render = this.renderView(groundHeight(scene));
    // A scene with a script blows wind from the first tick on.
    this.opening = [...engine.tickNeeds(), ...(scene.update ? engine.fields.needs() : [])];
    this.ready = compileNow(this.opening);
    // The past should reach back to the beginning, so what records it comes right after that.
    this.ready.then(() => compileNow([...this.history.needs(), ...this.engine.links.needs()])).catch(() => {}); // `ready` itself is for those who wait for it
    // Somebody may set down a gem when there is no line any more.
    this.ready.then(lateShaders).catch(() => {});
    // And its first buffer is asked for now: something may be built, and taken back, before time has ever passed.
    this.remembers = this.history.prepare(engine, this.moment());
  }

  get params(): Readonly<SolverParams> { return this.solverParams; }
  get bodyCount(): number { return this.roster.live; }
  get stats(): SimStats { return this.latest; }
  /** How far compiling the kernels for the first tick has come, 0..1. */
  get progress(): number { return effort(this.opening.filter((k) => k.compiled)) / effort(this.opening); }
  get tickMs(): number | null { return this.span?.latest ?? null; }
  get capacities(): Readonly<Capacities> { return this.engine.buffers.caps; }

  setParams(patch: Partial<SolverParams>): void {
    this.solverParams = { ...this.solverParams, ...patch };
    this.timings = 0;
    packParams(this.engine.buffers.paramWords, this.solverParams);
    this.paramsDirty = true;
  }

  // ------------------------------------------------------------------------------------------------------------------ stepping

  step(): void {
    if (this.destroyed) return;
    this.settle();
    // The first link of a scene without any, or the thousandth collider, may ask for a kernel that is still being compiled. Time waits for it.
    if (this.pending) return;
    const { device, engine, timer, returns } = this;
    if (engine.air) {
      engine.air.advance(this.tick, this.solverParams.dt);
      this.paramsDirty = true;
    }
    this.flushParams();
    const bytes = this.poseBytes;
    const enc = device.createCommandEncoder({ label: 'tick' });
    this.keepStart(enc);
    const tick = ++this.tick;
    this.turnReels(this.solverParams.dt);
    enc.copyBufferToBuffer(this.posesCurr, 0, this.posesPrev, 0, bytes);
    const timed = timer?.ready && tick % this.timingEvery === 0 ? timer : null;
    engine.encodeTick(enc, this.solverParams, timed, timed ? undefined : this.span?.whole());
    enc.copyBufferToBuffer(engine.buffers.poses, 0, this.posesCurr, 0, bytes);
    this.onTick?.(enc);
    const { impacts } = engine;
    if (this.watching.report) impacts?.encodeReport(enc, tick);
    if (tick % STATS_EVERY === 0) engine.stats.encode(enc, engine.slot, tick, this.followed);
    if (this.recording) this.history.record(enc, engine, this.moment());
    this.edits = [];
    const grabbed = engine.buffers.paramWords.u[PARAMS.grabBody]!;
    if (grabbed !== NONE) this.holdProbe.encode(enc, this.posesCurr, grabbed);
    timed?.resolve(enc);
    if (!timed) this.span?.resolve(enc);
    device.queue.submit([enc.finish()]);

    if (!timed) this.span?.collect();
    void this.holdProbe.collect().then((pose) => { if (pose) this.feel(grabbed, pose); });
    void impacts?.collect().then((list) => { if (this.watching.report) this.hear(list); });
    void timed?.collect().then((gpu) => { if (gpu) this.latest = { ...this.latest, gpu: this.averaged(gpu) }; });
    void engine.stats.collect().then((m) => { if (m && this.engine === engine && this.returns === returns) this.receive(m); });
  }

  watchImpacts(wanted: { picture: boolean; report: boolean }): void {
    this.watching = { ...wanted };
    if (!wanted.report) this.heard = [];
    void this.listen(this.engine);
  }

  takeImpacts(): readonly Impact[] { return this.heard.splice(0); }

  /** Starts or stops looking for impacts, as somebody wants to know or not. */
  private async listen(engine: Engine): Promise<void> {
    const wanted = (): boolean => !this.destroyed && this.engine === engine && (this.watching.picture || this.watching.report);
    if (wanted() && !engine.impacts) {
      const pass = await ImpactPass.create(this.device, engine.buffers, this.matterWords);
      // The world may be gone by now, and its buffers with it.
      if (!wanted() || engine.impacts) pass.destroy();
      else {
        pass.forget();
        engine.impacts = pass;
      }
    } else if (!wanted() && engine.impacts) {
      engine.impacts.destroy();
      engine.impacts = null;
    }
  }

  private hear(list: readonly RawImpact[]): void {
    const side = (body: number): ImpactSide => ({
      body, matter: this.matters[body]?.matter ?? 'none', size: this.sizes[body] ?? 0, mass: this.roster.isDynamic(body) ? this.roster.bodies[body]!.mass : 0,
    });
    for (const { bodyA, bodyB, ...rest } of list) this.heard.push({ ...rest, a: side(bodyA), b: side(bodyB) });
    if (this.heard.length > MOST_IMPACTS) this.heard.splice(0, this.heard.length - MOST_IMPACTS);
  }

  /** What the hand holds, as of a tick a moment ago. */
  private feel(body: number, { position, rotation }: { position: Vec3; rotation: Quat }): void {
    const { u, f } = this.engine.buffers.paramWords;
    if (this.destroyed || u[PARAMS.grabBody] !== body) return;
    const vector = (at: number): Vec3 => [f[at]!, f[at + 1]!, f[at + 2]!];
    const point = v3.add(position, quat.rotate(rotation, vector(PARAMS.grabAnchor))), most = f[PARAMS.grabMaxForce]!;
    const force = Math.min(most, f[PARAMS.grabStiffness]! * v3.distance(point, vector(PARAMS.grabTarget)));
    this.held = { body, mass: this.heldMass, rotation, point, force, strain: force / most };
  }

  /** The history begins with the state before the first tick. */
  private keepStart(enc: GPUCommandEncoder): void {
    if (this.history.last < 0 && this.recording) this.history.record(enc, this.engine, this.moment());
  }

  private moment(): Moment {
    return { tick: this.tick, words: this.engine.buffers.paramWords.u.slice(), params: this.solverParams, edits: this.edits, roster: this.roster.snapshot(), memory: structuredClone(this.scene.memory), reels: this.reels, stats: null, watched: null, turns: null };
  }

  private get poseBytes(): number { return this.engine.buffers.paramWords.u[PARAMS.bodyCount]! * POSE_WORDS * 4; }

  private receive(m: Measurement): void {
    const c = m.counters;
    const droppedPairs = c[CNT.PAIRS_DROPPED]!, droppedManifolds = c[CNT.MANIFOLDS_DROPPED]!, droppedMesh = c[CNT.MESH_DROPPED]!;
    const stats: SimStats = {
      tick: m.tick, bodies: this.roster.live, manifolds: c[CNT.MANIFOLDS]!, contacts: c[CNT.CONTACTS]!, pairs: c[CNT.PAIRS_BOX]! + c[CNT.PAIRS_OTHER]! + c[CNT.PAIRS_MESH]!,
      colors: c[CNT.COLORS]!, jacobiBodies: c[CNT.JACOBI]!, overflow: droppedPairs + droppedManifolds + droppedMesh > 0, maxPenetration: m.maxPenetration,
      maxJointError: m.maxJointError, meanJointError: m.meanJointError, kineticEnergy: m.kineticEnergy, brokenJoints: m.brokenJoints, gpu: this.latest.gpu,
    };
    const kept = this.history.moment(m.tick);
    if (kept) Object.assign(kept, { stats, watched: m.positions, turns: m.turns });
    if (this.shown) return;
    this.latest = stats;
    this.watched = m.positions;
    this.watchedTurns = m.turns;
    this.setLimit(c[CNT.COLORS]!);
    if (m.brokenJoints > 0) this.roster.tear();
    if (areCompiled(this.engine.links.needs())) void this.roster.masses.follow(m.brokenJoints, this.engine.links);
    if (this.latest.overflow && !this.growing && !this.full) void this.grow(droppedPairs, droppedManifolds, droppedMesh);
  }

  private averaged(gpu: NonNullable<SimStats['gpu']>): SimStats['gpu'] {
    const weight = 1 / Math.min(++this.timings, TIMING_MEMORY), before = this.latest.gpu;
    if (!before || weight === 1) return gpu;
    return Object.fromEntries(Object.entries(gpu).map(([phase, ms]) => [phase, ms * weight + (before[phase as GpuPhase] ?? ms) * (1 - weight)]));
  }

  /**
   * Every colour up to the limit costs a dispatch per iteration, used or not; bodies above it are solved Jacobi style. `colors` is what the scene
   * asks for whatever the limit. Bodies that are left over for another reason, because a clash was not repaired in time, do not need more of it.
   */
  private setLimit(colors: number): void {
    const recent = this.recentColors, { u } = this.engine.buffers.paramWords;
    recent.push(colors);
    if (recent.length < 2) return; // the contacts are still forming: all colours for a start, and then more room for change
    if (recent.length > COLOR_MEMORY) recent.shift();
    const next = Math.min(31, Math.max(...recent) + (recent.length < COLOR_MEMORY ? 2 : 1) * COLOR_SLACK);
    if (next === u[PARAMS.colorLimit]) return;
    u[PARAMS.colorLimit] = next;
    this.paramsDirty = true;
  }

  /** Builds a second engine with larger buffers while the first keeps running, then moves the state over between two ticks. */
  private async grow(droppedPairs: number, droppedManifolds: number, droppedMesh: number): Promise<void> {
    const { caps } = this.engine.buffers;
    const room = (now: number, dropped: number): number => (dropped > 0 ? Math.ceil(now * 1.5 + dropped * 2) : now);
    const next = growCapacities(caps, { pairs: room(caps.pairs, droppedPairs), manifolds: room(caps.manifolds, droppedManifolds), meshPairs: room(caps.meshPairs, droppedMesh) }, bindingLimit(this.device));
    if (next.pairs === caps.pairs && next.manifolds === caps.manifolds && next.meshPairs === caps.meshPairs) {
      this.full = true;
      return;
    }
    this.growing = true;
    const engine = await allocate(this.device, () => new Engine(this.device, this.extended, next, this.solverParams, this.surfaces));
    if (engine) await compileNow([...engine.tickNeeds(), ...engine.links.needs()]);
    this.growing = false;
    if (!engine) {
      this.full = true;
      return;
    }
    if (this.destroyed) {
      engine.destroy();
      return;
    }
    const old = this.engine;
    adoptParams(engine.buffers.paramWords.u, old.buffers.paramWords.u);
    engine.buffers.uploadParams();
    engine.buffers.uploadStaticAdjacency(this.roster.joints, this.roster.springs);
    engine.adopt(old);
    engine.links.settleExclusions();
    this.engine = engine;
    this.generation++;
    old.destroy();
    void this.listen(engine);
  }

  // -------------------------------------------------------------------------------------------------------------------- the past

  readonly past: Past = this.pastView();

  private pastView(): Past {
    // oxlint-disable-next-line typescript/no-this-alias
    const world = this;
    return {
      get first() { return world.history.first; },
      get last() { return world.history.last; },
      get at() { return world.shown?.at ?? null; },
      get alpha() { return world.shown ? Math.min(1, world.shown.at - world.shown.tick + 1) : 1; },
      show(at) { world.show(at); },
      resume() { world.settle(); return world.tick; },
      mark() { return world.mark(); },
      holds(mark) { return world.marks.includes(mark as WorldMark) && mark.tick >= world.history.first && mark.tick <= world.history.last; },
      revert(mark) { return world.revert(mark as WorldMark); },
    };
  }

  private show(at: number): void {
    const { history } = this;
    if (this.destroyed || history.last < history.first || this.waiting.length > 0) return;
    if (!this.shown) this.unfinished = this.edits.length > 0 ? this.mark() : null;
    const place = Math.min(history.last, Math.max(history.first, at));
    const tick = Math.min(history.last, Math.floor(place) + 1);
    if (this.shown?.tick !== tick) {
      const moment = history.moment(tick)!;
      this.enlist(moment.roster);
      this.enter(moment);
      const enc = this.device.createCommandEncoder({ label: 'past' });
      this.exhibit(enc, tick);
      this.device.queue.submit([enc.finish()]);
      this.engine.dropTree();
      for (let t = tick; t >= history.first; t--) {
        const { stats, watched, turns } = history.moment(t)!;
        if (!stats) continue;
        this.latest = stats;
        this.watched = watched ?? this.watched;
        this.watchedTurns = turns ?? this.watchedTurns;
        break;
      }
    }
    this.shown = { at: place, tick };
  }

  /** The end of a tick in the live buffers, and the way there in those of the renderer. */
  private exhibit(enc: GPUCommandEncoder, tick: number): void {
    const { history, engine } = this, { poses } = engine.buffers, bytes = this.poseBytes;
    // The later moment comes first, so that what appears in this tick has a place in the one before, too.
    history.restore(enc, engine, tick);
    enc.copyBufferToBuffer(poses, 0, this.posesCurr, 0, bytes);
    if (tick > history.first) {
      history.restore(enc, engine, tick - 1);
      enc.copyBufferToBuffer(poses, 0, this.posesPrev, 0, bytes);
      history.restore(enc, engine, tick);
    } else enc.copyBufferToBuffer(poses, 0, this.posesPrev, 0, bytes);
  }

  /** Counts, solver parameters and the grab of a tick. */
  private enter(moment: Moment): void {
    adoptParams(this.engine.buffers.paramWords.u, moment.words);
    this.engine.buffers.uploadParams();
  }

  /** Everybody who was in the world then, and nobody else. */
  private enlist(state: RosterState): void {
    const { roster } = this, before = roster.spawned, removed = new Set(roster.removed);
    roster.restore(state);
    state.spawned.forEach((s, slot) => {
      // The hull of a body that has been gone for a while may have made room for another.
      const { shape } = s?.solid ?? {}, lost = shape?.type === 'hull' && this.slotHulls[slot] !== shape.points;
      if (s && (s !== before[slot] || (lost && !roster.removed.has(roster.firstBody + slot)))) this.describe(this.engine, slot, s);
    });
    const changed = new Set([...removed].filter((i) => !roster.removed.has(i)));
    for (const i of roster.removed) if (!removed.has(i)) changed.add(i);
    if (changed.size > 0) this.redrawTriangles(changed);
  }

  /** Makes the moment on show the present. */
  private settle(): void {
    if (!this.shown) return;
    const { shown: { tick }, unfinished } = this;
    if (unfinished && tick === unfinished.tick) {
      this.revert(unfinished);
      return;
    }
    this.shown = null;
    this.goBack(tick);
    this.marks = this.marks.filter((m) => m.tick < tick);
  }

  private goBack(tick: number): void {
    const { history, engine, device, roster } = this, { buffers } = engine, { queue } = device;
    const submit = (record: (enc: GPUCommandEncoder) => void): void => {
      const enc = device.createCommandEncoder({ label: 'return' });
      record(enc);
      queue.submit([enc.finish()]);
    };
    const linkUp = (): void => {
      buffers.uploadStaticAdjacency(roster.joints, roster.springs);
      engine.links.settleExclusions();
    };
    const end = history.moment(tick)!, key = history.start(tick), begin = history.moment(key)!, start = Math.max(key, tick - REHEARSAL);
    // What strikes and breaks in the ticks that run again has been seen and heard.
    const { impacts } = engine;
    engine.impacts = null;
    engine.fields.clear();
    this.enlist(end.roster);
    this.enter(begin);
    submit((enc) => {
      history.restore(enc, engine, key);
      history.restoreSolver(enc, engine, key, buffers.paramWords.f[PARAMS.dt]!);
    });
    engine.solver.restartColoring();
    linkUp();
    for (const spring of new Set([...this.reels.keys(), ...begin.reels.keys()])) this.setReel(engine, spring, begin.reels.get(spring) ?? { rest: roster.springs[spring]!.rest, speed: 0 });
    // Motors and masses that changed on the way to the first tick. Whatever the edits do to bodies is about to be overwritten.
    for (let t = key + 1; t <= start; t++) for (const edit of history.moment(t)!.edits) edit(engine);
    engine.fields.clear();
    // Winches went on turning between those edits.
    for (const [spring, reel] of history.moment(start)!.reels) this.setReel(engine, spring, reel);
    submit((enc) => {
      if (start > history.first) history.restore(enc, engine, start - 1);
      history.restore(enc, engine, start, 1 / end.params.substeps);
    });
    for (let t = start + 1; t <= tick; t++) {
      const moment = history.moment(t)!;
      this.enter(moment);
      for (const edit of moment.edits) edit(engine);
      submit((enc) => {
        engine.encodeTick(enc, moment.params, null);
        if (t < tick) history.restore(enc, engine, t);
      });
    }
    submit((enc) => {
      this.exhibit(enc, tick);
      impacts?.encodeStart(enc);
      impacts?.encodeEnd(enc);
    });
    engine.impacts = impacts;
    linkUp();

    end.memory?.forEach((kept, i) => Object.assign(this.scene.memory![i]!, structuredClone(kept)));
    history.truncate(tick);
    this.tick = tick;
    this.edits = [];
    this.returns++;
    this.recentColors.length = 0;
    this.motorSpeeds.clear();
    this.reels = end.reels;
    buffers.paramWords.u[PARAMS.grabBody] = NONE;
    this.held = null;
    // What a script has done to the wind belongs to the world. All other parameters are the visitor's and stay as they are.
    if (this.windy) this.solverParams = { ...this.solverParams, wind: end.params.wind };
    packParams(buffers.paramWords, this.solverParams);
    this.paramsDirty = true;
    engine.dropTree();
    if (end.stats) this.latest = end.stats;
    // Links may have broken since then without anybody having come or gone, which leaves the roster as it is.
    roster.forgetBroken();
    void roster.masses.follow(this.latest.brokenJoints, engine.links);
  }

  private mark(): WorldMark {
    this.settle();
    if (this.history.last < 0) {
      const enc = this.device.createCommandEncoder({ label: 'start' });
      this.flushParams();
      this.keepStart(enc);
      this.device.queue.submit([enc.finish()]);
    }
    this.marks = this.marks.filter((m) => m.tick >= this.history.first);
    const mark: WorldMark = { tick: this.tick, edits: this.edits.length, roster: this.roster.snapshot() };
    this.marks.push(mark);
    return mark;
  }

  private revert(mark: WorldMark): boolean {
    const { history } = this;
    if (this.destroyed || !this.past.holds(mark)) return false;
    this.marks = this.marks.slice(0, this.marks.indexOf(mark) + 1);
    const edits = (mark.tick === this.tick ? this.edits : history.moment(mark.tick + 1)?.edits ?? []).slice(0, mark.edits);
    this.shown = null;
    this.waiting.length = 0;
    this.goBack(mark.tick);
    this.enlist(mark.roster);
    this.countAll();
    this.engine.buffers.uploadStaticAdjacency(this.roster.joints, this.roster.springs);
    this.flushParams();
    this.engine.links.settleExclusions();
    for (const edit of edits) this.edit(edit);
    return true;
  }

  /**
   * Does something to the world that the history has to know: at once if the kernels are there, otherwise when they are, always in the order of the
   * calls. Until then no time passes, so that every tick on record has either all of a change or nothing.
   */
  private edit(act: Edit, needs: readonly Kernel[] = []): void {
    if (this.waiting.length === 0 && areCompiled(needs)) {
      act(this.engine);
      this.edits.push(act);
      return;
    }
    this.waiting.push({ needs, act });
    compileNow(needs).then(() => {
      while (!this.destroyed && this.waiting[0] && areCompiled(this.waiting[0].needs)) {
        const { act: next } = this.waiting.shift()!;
        next(this.engine);
        this.edits.push(next);
      }
    }, () => { this.waiting.length = 0; });
  }

  get pending(): boolean {
    if (this.engine.canTick()) return this.waiting.length > 0;
    void compileNow(this.engine.tickNeeds()).catch(() => {});
    return true;
  }

  /** The kernels are there to record the present and to come back to it. */
  private get recording(): boolean { return areCompiled(this.history.needs()) && areCompiled(this.engine.links.needs()); }

  /** Brings the uniform up to date with who is there. */
  private countAll(): void {
    const { u } = this.engine.buffers.paramWords, { roster } = this;
    u[PARAMS.bodyCount] = roster.bodyCount;
    u[PARAMS.colliderCount] = roster.colliderCount;
    u[PARAMS.bvhLeafCount] = nextPow4(roster.colliderCount);
    u[PARAMS.jointCount] = roster.joints.length;
    u[PARAMS.springCount] = roster.springs.length;
    this.paramsDirty = true;
  }

  // ------------------------------------------------------------------------------------------------------------------ handling

  async pick(origin: Vec3, direction: Vec3, except = NONE, from = NONE): Promise<PickHit | null> {
    const length = Math.hypot(...direction);
    if (this.destroyed || !(length > 0)) return null;
    const unit: Vec3 = [direction[0] / length, direction[1] / length, direction[2] / length];
    // The engine may be replaced meanwhile, but not its kernels.
    await compileNow(this.engine.pickNeeds());
    if (this.destroyed) return null;
    this.flushParams();
    this.engine.refreshTree();
    const [solid, skin] = await Promise.all([this.engine.rays.cast(origin, unit, { except, from }), from === NONE ? this.engine.surfacePicker.cast(origin, unit, 1e6) : null]);
    // Cloth vertices are spheres just outside the skin, so the two agree to within a radius wherever both are hit.
    const hit = !solid || (skin && skin.distance < solid.distance) ? skin : solid;
    return hit && { ...hit, dynamic: this.roster.isDynamic(hit.body) };
  }

  grab(body: number, local: Vec3, target: Vec3): boolean {
    this.settle();
    const { roster } = this;
    if (!roster.isDynamic(body)) return false;
    const { u, f } = this.engine.buffers.paramWords;
    // Pulling one link of a chain or one vertex of a cloth has to move all that hangs on it, so the spring is made for the
    // mass of the whole assembly. The limits keep a light body from being torn off by the force meant for a heavy one.
    const own = roster.bodies[body]!.mass;
    this.heldMass = this.massAround(body);
    const mass = Math.min(this.heldMass, 2000 * own);
    const omega = 2 * Math.PI * GRAB_FREQUENCY;
    u[PARAMS.grabBody] = body;
    f[PARAMS.grabStiffness] = mass * omega * omega;
    f[PARAMS.grabDamping] = 2 * mass * omega;
    f[PARAMS.grabMaxForce] = Math.max(400 * own, 40 * mass);
    f.set(local, PARAMS.grabAnchor);
    f[PARAMS.grabTurnX] = SWINGING;
    this.held = null;
    this.moveGrab(target);
    return true;
  }

  moveGrab(target: Vec3): void {
    this.engine.buffers.paramWords.f.set(target, PARAMS.grabTarget);
    this.paramsDirty = true;
  }

  releaseGrab(): void {
    this.engine.buffers.paramWords.u[PARAMS.grabBody] = NONE;
    this.paramsDirty = true;
    this.held = null;
  }

  turnGrab(rotation: Quat | null): void {
    const { f } = this.engine.buffers.paramWords, side = rotation && rotation[3] < 0 ? -1 : 1;
    f.set(rotation ? [side * rotation[0], side * rotation[1], side * rotation[2]] : [SWINGING, 0, 0], PARAMS.grabTurnX);
    this.paramsDirty = true;
  }

  field(event: FieldEvent): void {
    this.settle();
    this.edit((engine) => engine.fields.add(event));
  }

  setWind(wind: Vec3): void {
    this.settle();
    this.windy = true;
    // No more than a saved world may have.
    const now = wind.map((v) => Math.min(MOST_WIND, Math.max(-MOST_WIND, v))) as Vec3;
    if (now.every((v, c) => v === this.solverParams.wind[c])) return;
    this.edit((engine) => {
      this.solverParams = { ...this.solverParams, wind: now };
      engine.buffers.paramWords.f.set(now, PARAMS.wind);
      this.paramsDirty = true;
    });
  }

  setMotorSpeed(joint: number, speed: number): void {
    this.settle();
    if (this.motorSpeeds.get(joint) === speed || !(joint >= 0 && joint < this.roster.joints.length)) return;
    this.motorSpeeds.set(joint, speed);
    const words = new Float32Array([speed]);
    this.edit((engine) => this.device.queue.writeBuffer(engine.buffers.joints, (joint * JOINT_WORDS + JOINT.motorSpeed) * 4, words));
  }

  setReelSpeed(spring: number, speed: number): void {
    this.settle();
    const desc = this.roster.springs[spring], now = this.reels.get(spring);
    if (!desc || desc.mode === 'spring' || (now?.speed ?? 0) === speed) return;
    this.reels = new Map(this.reels).set(spring, { rest: now?.rest ?? desc.rest, speed });
    const words = new Float32Array([speed]);
    this.edit((engine) => this.device.queue.writeBuffer(engine.buffers.springs, (spring * SPRING_WORDS + SPRING.reel) * 4, words));
  }

  private setReel(engine: Engine, spring: number, { rest, speed }: Reel): void {
    const at = spring * SPRING_WORDS * 4;
    this.device.queue.writeBuffer(engine.buffers.springs, at + SPRING.rest * 4, new Float32Array([rest]));
    this.device.queue.writeBuffer(engine.buffers.springs, at + SPRING.reel * 4, new Float32Array([speed]));
  }

  /** What the winches do in a tick. */
  private turnReels(dt: number): void {
    if (![...this.reels.values()].some((r) => r.speed !== 0)) return;
    this.reels = new Map([...this.reels].map(([spring, { rest, speed }]) => [spring, { rest: Math.max(0, rest + speed * dt), speed }]));
  }

  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void {
    this.settle();
    if (!this.roster.bodies[body] || this.roster.removed.has(body)) return;
    const lin = new Float32Array(linVel), ang = angVel && new Float32Array(angVel), at = body * VELOCITY_WORDS * 4;
    this.edit((engine) => {
      this.device.queue.writeBuffer(engine.buffers.velocities, at, lin);
      if (ang) this.device.queue.writeBuffer(engine.buffers.velocities, at + 16, ang);
      engine.invalidateTree();
    });
  }

  // ------------------------------------------------------------------------------------------------------------------- editing

  spawn(spec: SpawnSpec): number {
    this.settle();
    const { roster } = this;
    // First, because it may set slots free.
    if (spec.shape.type === 'hull') this.makeRoom(spec.shape.points);
    const { slot, evict } = roster.nextSlot();
    if (slot < 0) return -1;
    const body = roster.firstBody + slot;
    if (evict && this.bury(body)) this.reap();
    const { shape } = spec;
    const { volume, moments } = solidProperties(shape);
    const density = spec.density ?? 1000, friction = spec.friction ?? 0.6;
    const desc: BodyDesc = {
      pos: spec.pos, rot: spec.rot ?? [0, 0, 0, 1], linVel: spec.linVel ?? [0, 0, 0], angVel: spec.angVel ?? [0, 0, 0], motion: spec.motion ?? 'dynamic',
      mass: density * volume, inertia: [density * moments[0], density * moments[1], density * moments[2]], gravityScale: 1,
    };
    const solid: ColliderDesc = {
      body, shape, pos: [0, 0, 0], rot: [0, 0, 0, 1], frictionStatic: friction, frictionDynamic: friction, group: 1, mask: 0xffff, family: 0,
    };
    const look: MaterialDesc = spec.material ?? { color: [0.75, 0.72, 0.66] };
    const spawned: Spawned = { desc, solid, matter: matterOf(look, density), material: this.addMaterial(look) };
    roster.place(slot, spawned);
    this.countAll();

    const pose = new Float32Array(POSE_WORDS), velocity = new Float32Array(VELOCITY_WORDS);
    packPose(pose, 0, desc.pos, desc.rot);
    packVelocity(velocity, 0, desc.linVel, desc.angVel);
    this.edit((engine) => {
      const { buffers } = engine, { queue } = this.device;
      this.describe(engine, slot, spawned);
      for (const b of [buffers.poses, this.posesPrev, this.posesCurr]) queue.writeBuffer(b, body * POSE_WORDS * 4, pose);
      queue.writeBuffer(buffers.velocities, body * VELOCITY_WORDS * 4, velocity);
      engine.invalidateTree();
    });
    return body;
  }

  /** Writes what does not change about a spawned body. */
  private describe(engine: Engine, slot: number, { desc, solid, matter, material }: Spawned): void {
    const write = (target: GPUBuffer, index: number, words: number, pack: (w: Words) => void): void => {
      const w = new Words(words);
      pack(w);
      this.device.queue.writeBuffer(target, index * words * 4, w.f);
    };
    const { buffers } = engine, { body, shape } = solid, hull = shape.type === 'hull' ? this.keepHull(engine, slot, shape.points) : 0;
    if (shape.type !== 'hull') this.slotHulls[slot] = undefined;
    buffers.hold(shape);
    this.matters[body] = { matter, material };
    this.sizes[body] = boundingRadius(solid);
    this.device.queue.writeBuffer(this.matterWords, body * 4, new Uint32Array([matterWord(this.matters[body])]));
    write(buffers.bodies, body, BODY_WORDS, (w) => packBody(w, 0, desc, boundingRadius(solid)));
    write(buffers.colliders, buffers.packed.colliderCount + slot, COLLIDER_WORDS, (w) => {
      packCollider(w, 0, solid, hullBase(buffers.caps) + hull);
      if (hull < 0) w.u[COLLIDER.shape] = NONE;
    });
    this.portray(slot, { desc, solid, matter, material }, Math.max(0, hull));
  }

  /** What the renderer knows of a spawned body. */
  private portray(slot: number, { solid: { body, shape }, material }: Spawned, hull: number): void {
    const w = new Words(VISUAL_WORDS);
    packVisual(w, 0, { body, shape, pos: [0, 0, 0], rot: [0, 0, 0, 1], material }, hull);
    this.device.queue.writeBuffer(this.visuals, (this.scene.visuals.length + slot) * VISUAL_WORDS * 4, w.f);
  }

  /** The hulls of the spawned bodies that are there, by slot. */
  private *livingHulls(): Generator<readonly [number, readonly Vec3[]]> {
    const { roster } = this;
    for (const [slot, s] of roster.spawned.entries()) if (s?.solid.shape.type === 'hull' && !roster.removed.has(roster.firstBody + slot)) yield [slot, s.solid.shape.points];
  }

  /** Where hulls of all sizes fill the table, the oldest of the bodies that have one make way for the next, as the oldest do when all slots are taken. */
  private makeRoom(points: readonly Vec3[]): void {
    const { hullTable: table, roster } = this, room = this.engine.buffers.caps.hulls;
    const living = new Map(this.livingHulls());
    // Some of them may still wait for their record (edit).
    if (table.size + table.growth([points, ...living.values()]) <= room) return;
    const needed = (): number => {
      const kept = new HullTable();
      return this.sceneHulls + kept.growth([points, ...living.values()]);
    };
    let linked = false;
    for (const slot of roster.oldest.slice()) {
      if (needed() <= room) break;
      if (living.delete(slot)) linked = this.bury(roster.firstBody + slot) || linked;
    }
    if (linked) this.reap();
  }

  /**
   * Where the hull of a spawned body lies in the table, or -1 without any room: that only happens to one that is gone in the end, while the ticks
   * of its days are run again. Whoever comes back later gets its record anew (enlist), so only the living hold on to theirs.
   */
  private keepHull(engine: Engine, slot: number, points: readonly Vec3[]): number {
    const { hullTable: table, slotHulls } = this, { colliders, caps } = engine.buffers;
    if (table.size + table.growth([points]) > caps.hulls) {
      table.truncate(this.sceneHulls);
      const living = new Map(this.livingHulls()), first = engine.buffers.packed.colliderCount;
      // The living move together. The others lose their record, and with it their shape.
      slotHulls.forEach((held, i) => {
        if (!held || i === slot) return;
        const stays = living.get(i) === held, at = stays ? table.add(held) : 0, word = (first + i) * COLLIDER_WORDS;
        if (!stays) slotHulls[i] = undefined;
        this.device.queue.writeBuffer(colliders, (word + (stays ? COLLIDER.hull : COLLIDER.shape)) * 4, new Uint32Array([stays ? hullBase(caps) + at : NONE]));
        if (stays) this.portray(i, this.roster.spawned[i]!, at);
      });
      this.uploadHulls(engine, this.sceneHulls);
    }
    if (table.size + table.growth([points]) > caps.hulls) {
      slotHulls[slot] = undefined;
      return -1;
    }
    const before = table.size, at = table.add(points);
    this.uploadHulls(engine, before);
    slotHulls[slot] = points;
    return at;
  }

  private uploadHulls({ buffers }: Engine, from: number): void {
    const words = this.hullTable.data(from);
    if (words.length === 0) return;
    this.device.queue.writeBuffer(buffers.colliders, (hullBase(buffers.caps) + from) * 16, words);
    this.device.queue.writeBuffer(this.hulls, from * 16, words);
  }

  addMaterial(material: MaterialDesc): number {
    const key = JSON.stringify(material);
    const known = this.materialSlots.get(key);
    if (known !== undefined) return known;
    // When the table is full the newest entry is repainted. Only a script inventing colours without end gets here.
    const capacity = this.materials.size / (MATERIAL_WORDS * 4);
    const slot = Math.min(this.materialCount, capacity - 1);
    if (slot === this.materialCount) this.materialCount++;
    else for (const [k, v] of this.materialSlots) if (v === slot) this.materialSlots.delete(k);
    this.materialSlots.set(key, slot);
    const w = new Words(MATERIAL_WORDS);
    packMaterial(w, 0, material);
    this.device.queue.writeBuffer(this.materials, slot * MATERIAL_WORDS * 4, w.f);
    return slot;
  }

  /**
   * Takes a body out of the world. A vertex of a cloth or soft body takes with it the piece it belongs to. Where something is torn only the GPU
   * knows the pieces, and the removal follows a few frames later. Planes stay.
   */
  remove(body: number): void {
    this.settle();
    const { roster, returns } = this;
    if (!roster.isRemovable(body)) return;
    if (!isParticle(roster.bodies[body]!)) this.takeOut([body]);
    else if (!roster.torn) this.takeOut(roster.softPiece(body));
    else {
      void this.engine.links.readBroken(0, roster.springs.length).then((broken) => {
        if (broken && !this.destroyed && this.returns === returns && !roster.removed.has(body)) this.takeOut(roster.softPiece(body, new Set(broken.springs)));
      });
    }
  }

  private takeOut(bodies: readonly number[]): void {
    for (const i of bodies) this.bury(i);
    this.reap();
    this.redrawTriangles(new Set(bodies));
  }

  /** Breaks what hangs on removed bodies. */
  private reap(): void {
    this.edit((engine) => engine.links.reap(), this.engine.links.needs());
    this.weigh();
  }

  private weigh(masses = this.roster.masses.find()): void { this.edit((engine) => engine.links.weigh(masses), this.engine.links.needs()); }

  cut(a: Vec3, b: Vec3, c: Vec3): void {
    this.settle();
    this.roster.tear();
    this.edit((engine) => {
      this.flushParams();
      engine.links.cut(a, b, c);
    }, this.engine.links.needs());
  }

  async move(body: number, pos: Vec3, rot: Quat): Promise<void> {
    this.settle();
    const { roster, tick, returns } = this, { queue } = this.device;
    if (!roster.isRemovable(body)) return;
    const members = roster.assembly(body), { poses } = await this.readState();
    // Only while it stands still does anybody know where things are.
    if (this.destroyed || this.tick !== tick || this.returns !== returns || this.shown) return;
    const place = (i: number): Vec3 => [poses[i * POSE_WORDS]!, poses[i * POSE_WORDS + 1]!, poses[i * POSE_WORDS + 2]!];
    const lie = (i: number): Quat => [...poses.subarray(i * POSE_WORDS + 4, i * POSE_WORDS + 8)] as Quat;
    const from = place(body), turn = quat.mul(rot, quat.conj(lie(body)));
    const moved = members.map((i) => {
      const pose = new Float32Array(POSE_WORDS);
      packPose(pose, 0, v3.add(pos, quat.rotate(turn, v3.sub(place(i), from))), quat.normalize(quat.mul(turn, lie(i))));
      return { i, pose };
    });
    this.edit((engine) => {
      const { buffers } = engine, rest = new Float32Array(VELOCITY_WORDS);
      for (const { i, pose } of moved) {
        for (const b of [buffers.poses, this.posesPrev, this.posesCurr]) queue.writeBuffer(b, i * POSE_WORDS * 4, pose);
        queue.writeBuffer(buffers.velocities, i * VELOCITY_WORDS * 4, rest);
      }
      engine.invalidateTree();
    });
  }

  part(collider: number): Part | null {
    const { roster, scene } = this;
    if (collider < 0 || collider >= roster.colliderCount) return null;
    const spawned = roster.spawned[collider - roster.firstCollider];
    if (spawned) return { collider: spawned.solid, body: spawned.desc, material: this.material(spawned.material), alone: true, added: true };
    let part = this.parts.get(collider);
    if (!part) {
      this.solids ??= scene.colliders.filter((c) => c.shape.type !== 'plane');
      const solid = this.solids[collider]!, material = scene.visuals.find((v) => v.body === solid.body)?.material ?? 0;
      part = { collider: solid, body: scene.bodies[solid.body]!, material: this.material(material), alone: this.solids.filter((c) => c.body === solid.body).length === 1, added: false };
      this.parts.set(collider, part);
    }
    return part;
  }

  private material(index: number): MaterialDesc {
    const key = [...this.materialSlots].find(([, slot]) => slot === index)?.[0];
    return key ? JSON.parse(key) as MaterialDesc : { color: [0.7, 0.7, 0.7] };
  }

  link(from: PickHit, to: PickHit | null, kind: LinkKind, strength = Infinity): number {
    this.settle();
    const { roster, solverParams } = this, hinge = kind === 'hinge';
    // A joint is fastened where its body B says. A hinge belongs to the point where the hand began.
    const air: PickHit = { ...from, body: roster.worldBody, local: from.point };
    const end = !to || to.body < 0 ? { ...(to ?? air), body: roster.worldBody, local: (to ?? air).point } : to;
    const [a, b] = hinge ? [end, from] : [from, end];
    const bodyA = a.body, bodyB = b.body, at = b.local;
    const descA = roster.bodies[bodyA], descB = roster.bodies[bodyB];
    if (!descA || !descB || bodyA === bodyB || (!roster.isDynamic(bodyA) && !roster.isDynamic(bodyB))) return -1;
    if (roster.removed.has(bodyA) || roster.removed.has(bodyB)) return -1;
    const joint = kind === 'ball' || kind === 'weld' || hinge, links = joint ? 'joints' : 'springs';
    const { index, spoils } = roster.linkSlot(links, this.engine.buffers.caps[links], this.history.first);
    if (index < 0) return -1;
    if (spoils) this.history.clear();

    const h = solverParams.dt / solverParams.substeps;
    const w = new Words(joint ? JOINT_WORDS : SPRING_WORDS), frame = hinge ? quat.fromTo([1, 0, 0], from.normal) : quat.identity();
    if (joint) {
      const rigid = kind !== 'ball' && !isParticle(descA) && !isParticle(descB);
      const desc: JointDesc = {
        bodyA, bodyB, anchorA: a.local, anchorB: at, frameA: [0, 0, 0, 1], frameB: [0, 0, 0, 1], linear: [true, true, true],
        angular: { type: rigid ? (hinge ? 'hinge' : 'fixed') : 'free' }, linearStiffness: Infinity, angularStiffness: Infinity, breakForce: strength, breakTorque: Infinity,
        collide: kind === 'ball',
      };
      roster.join('joints', index, desc);
      packJoint(w, 0, desc, roster.bodies, h, roster.masses.find()[index]!);
    } else {
      // The spring is matched to what hangs on it: about 1.5 Hz, lightly damped.
      const inverse = (i: number): number => (roster.isDynamic(i) ? 1 / this.massAround(i) : 0);
      const mass = 1 / (inverse(bodyA) + inverse(bodyB)), omega = 2 * Math.PI * 1.5;
      const desc: SpringDesc = {
        bodyA, bodyB, anchorA: a.local, anchorB: at, rest: 1, mode: kind, stiffness: mass * omega * omega, damping: 0.2 * mass * omega, breakForce: Infinity,
        radius: 0.018, material: this.addMaterial(kind === 'rope' ? { color: [0.78, 0.68, 0.5], roughness: 0.9 } : { color: [0.55, 0.57, 0.6], roughness: 0.35, metalness: 0.9 }),
      };
      roster.join('springs', index, desc);
      packSpring(w, 0, desc, roster.bodies, h, roster.masses.find()[roster.joints.length + index]!);
    }
    this.countAll();
    this.flushParams();
    this.edit(({ buffers, links: editor }) => {
      this.device.queue.writeBuffer(buffers[links], index * w.f.byteLength, w.f);
      if (joint) editor.attachJoint(index, frame);
      else editor.attachSpring(index);
      buffers.uploadStaticAdjacency(roster.joints, roster.springs);
      editor.settleExclusions();
    }, [...this.engine.links.needs(), ...this.engine.solver.linkNeeds(links)]);
    this.weigh();
    return index;
  }

  unlink(joint: number): void {
    this.settle();
    const { roster } = this;
    if (!roster.untie(joint, this.tick)) return;
    this.edit(({ links }) => links.untie(joint), this.engine.links.needs());
    this.weigh();
  }

  isLinked(joint: number): boolean { return joint >= 0 && joint < this.roster.joints.length && !this.roster.masses.isGone('joints', joint); }

  // ------------------------------------------------------------------------------------------------------------------ the rest

  snapshot(): Promise<Snapshot | null> {
    if (this.destroyed) return Promise.resolve(null);
    const materials = [...this.scene.materials];
    for (const [key, slot] of this.materialSlots) materials[slot] ??= JSON.parse(key) as MaterialDesc;
    return takeSnapshot(this.device, this.engine.buffers, this.roster, this.scene, materials, this.solverParams);
  }

  async readState(): Promise<{ poses: Float32Array; velocities: Float32Array }> {
    const { buffers } = this.engine;
    const count = buffers.paramWords.u[PARAMS.bodyCount]!;
    const [poses, velocities] = await Promise.all([
      readBuffer(this.device, buffers.poses, 0, count * POSE_WORDS * 4), readBuffer(this.device, buffers.velocities, 0, count * VELOCITY_WORDS * 4),
    ]);
    return { poses: new Float32Array(poses), velocities: new Float32Array(velocities) };
  }

  refreshTree(): void {
    this.flushParams();
    this.engine.refreshTree();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.engine.destroy();
    this.history.destroy();
    this.holdProbe.destroy();
    this.timer?.destroy();
    this.span?.destroy();
    this.surfaces.forEach(destroySurface);
    for (const b of [this.posesPrev, this.posesCurr, this.visuals, this.materials, this.matterWords, this.hulls]) b.destroy();
  }

  private flushParams(): void {
    if (!this.paramsDirty) return;
    this.engine.buffers.uploadParams();
    this.paramsDirty = false;
  }

  /** Marks a body as dead: the broadphase, the solver and the renderer pass over it from now on. Returns whether links hang on it. */
  private bury(body: number): boolean {
    const { roster } = this;
    if (this.engine.buffers.paramWords.u[PARAMS.grabBody] === body) this.releaseGrab();
    const flags = new Uint32Array([bodyFlags(roster.bodies[body]!) | BF.DEAD]);
    this.edit((engine) => {
      this.device.queue.writeBuffer(engine.buffers.bodies, (body * BODY_WORDS + BODY.flags) * 4, flags);
      engine.invalidateTree();
    });
    return roster.bury(body, this.tick);
  }

  /** Draws the triangles of removed vertices as nothing, and those of all others. `changed`: whose lot is a new one. */
  private redrawTriangles(changed: ReadonlySet<number>): void {
    const { removed } = this.roster;
    this.surfaceDescs.forEach(({ triangles }, s) => {
      if (!triangles.some((v) => changed.has(v))) return;
      const left = triangles.slice();
      for (let t = 0; t < left.length; t += 3) {
        const corners = [left[t]!, left[t + 1]!, left[t + 2]!];
        if (corners.some((v) => removed.has(v))) left.fill(left[t]!, t, t + 3);
      }
      this.device.queue.writeBuffer(this.surfaces[s]!.triangles, 0, left);
    });
  }

  private massAround(body: number): number { return this.roster.assembly(body).reduce((sum, i) => sum + this.roster.bodies[i]!.mass, 0); }

  /** The renderer reads this object every frame, so it always reflects the current engine. */
  private renderView(groundY: number | null): RenderWorld {
    // The getters of the literal have a `this` of their own.
    // oxlint-disable-next-line typescript/no-this-alias
    const world = this;
    return {
      get generation() { return world.generation; },
      posesPrev: this.posesPrev,
      posesCurr: this.posesCurr,
      bodyCapacity: this.engine.buffers.caps.bodies,
      get bodies() { return world.engine.buffers.bodies; },
      visuals: this.visuals,
      get hulls() { return world.hullTable.size > 0 ? world.hulls : null; },
      get visualCount() { return world.roster.visualCount; },
      materials: this.materials,
      get materialCount() { return world.materialCount; },
      get bodyInfo() { return world.engine.solver.bodyInfo; },
      surfaces: this.surfaces,
      get springs() { return world.engine.buffers.springs; },
      get springCount() { return world.roster.springs.length; },
      get contacts() {
        if (world.shown) return null;   // the history does not have those of every tick
        const { manifolds, counters } = world.engine.buffers;
        return { manifolds: manifolds[world.engine.slot], counters };
      },
      get joints() { return { buffer: world.engine.buffers.joints, count: world.roster.joints.length }; },
      get bvh() {
        const { bvh, leaves, colliders, paramWords: { u } } = world.engine.buffers;
        return { nodes: bvh, leaves, colliders, leafCount: u[PARAMS.bvhLeafCount]!, colliderCount: u[PARAMS.colliderCount]! };
      },
      get clock() {
        const { dt, gravity } = world.solverParams;
        return { tick: world.tick, tickSeconds: dt, gravity: -gravity[1] };
      },
      get impacts() {
        const { impacts } = world.engine;
        return impacts && !world.shown ? { buffer: impacts.list, capacity: IMPACT_CAPACITY } : null;
      },
      groundY,
    };
  }
}

const matterWord = ({ matter, material }: BodyMatter): number => (matterCode(matter) << 12) | (material < 0 ? 0xfff : Math.min(material, 0xffe));

const bindingLimit = (device: GPUDevice): number => Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);

function destroySurface(s: RenderSurface): void {
  s.triangles.destroy();
  s.tearSprings?.destroy();
  s.uvs?.destroy();
}

/** Runs an engine factory. Null when the device is out of memory for its buffers. What the renderer adds later is a few percent of that and goes unchecked. */
async function allocate(device: GPUDevice, create: () => Engine): Promise<Engine | null> {
  device.pushErrorScope('out-of-memory');
  const engine = create();
  if ((await device.popErrorScope()) === null) return engine;
  engine.destroy();
  return null;
}
