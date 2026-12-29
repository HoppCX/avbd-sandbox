import { groundHeight } from '../scene/ground.ts';
import { solidProperties } from '../scene/builder.ts';
import type { BodyDesc, ColliderDesc, JointDesc, MaterialDesc, SceneDesc, SolverParams, SpawnSpec, SpringDesc, SurfaceDesc, Vec3 } from '../scene/types.ts';
import { watchedBodies } from '../scene/shots.ts';
import { DEFAULT_PARAMS } from '../sim/defaults.ts';
import { matterCode, matterOf, mattersOf, type BodyMatter } from '../sim/matter.ts';
import type { FieldEvent, GpuPhase, Impact, ImpactSide, PickHit, RenderSurface, RenderWorld, SimStats, SimWorld } from '../sim/types.ts';
import { growCapacities, nextPow4, planCapacities, type Capacities } from './buffers.ts';
import { areCompiled, compileNow } from './compile.ts';
import type { GpuContext } from './device.ts';
import { Engine } from './engine.ts';
import { readBuffer, type Kernel } from './kernel.ts';
import { LinkMasses } from './link-masses.ts';
import {
  ADJ, BF, BODY, BODY_WORDS, CNT, COLLIDER_WORDS, JOINT, JOINT_WORDS, NONE, PARAMS, POSE_WORDS, SPRING_WORDS, VELOCITY_WORDS, Words,
  bodyFlags, boundingRadius, buildStaticAdjacency, isParticle, packBody, packCollider, packJoint, packParams, packPose, packSpring, packVelocity,
} from './layout.ts';
import { IMPACT_CAPACITY, ImpactPass, type RawImpact } from './passes/impacts.ts';
import { PhaseTimer } from './passes/phase-timer.ts';
import type { Measurement } from './passes/stats.ts';
import { MATERIAL_WORDS, VISUAL_WORDS, packMaterial, packVisual, uploadSurface } from './render-data.ts';

/** Materials added while running: the tools use a handful, scripts perhaps a few more. */
const SPARE_MATERIALS = 128;
/** Ticks between measurements, and between those that also time the phases. */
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

type LinkEnds = Pick<JointDesc, 'bodyA' | 'bodyB' | 'collide'>;

/** The body that links to thin air hang from. It has no collider and sits at the origin. */
const WORLD_BODY: BodyDesc = {
  pos: [0, 0, 0], rot: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], motion: 'static', mass: 0, inertia: [0, 0, 0], gravityScale: 1,
};

/** Where the objects added at run time go: one body, one collider and one visual each, in slots after the scene's own. */
interface SpawnPool {
  readonly firstBody: number;
  readonly firstCollider: number;
  readonly firstVisual: number;
  readonly size: number;
  /** Slots that have been handed out at least once. */
  used: number;
  /** Live slots, oldest first. */
  order: number[];
  free: number[];
}

/** Kernels that take several times as long to compile as the others. If one of them came last, all would wait for it alone. */
const LONG = ['narrowphase.round', 'narrowphase.box', 'primal', 'dual.dualJoints', 'dual.contacts', 'sort.small'];
const longestFirst = (list: readonly Kernel[]): Kernel[] => [...list.filter((k) => LONG.includes(k.label)), ...list.filter((k) => !LONG.includes(k.label))];

/** AVBD on the GPU. State lives in GPU buffers; the CPU keeps descriptions (masses, links) but never positions. */
export class GpuWorld implements SimWorld {
  readonly scene: SceneDesc;
  readonly render: RenderWorld;
  watched: ReadonlyMap<number, Vec3> = new Map();
  private readonly device: GPUDevice;
  /** Bodies the camera wants to know about. */
  private readonly followed: readonly number[];
  private readonly timer: PhaseTimer | null;
  private readonly posesPrev: GPUBuffer;
  private readonly posesCurr: GPUBuffer;
  private readonly visuals: GPUBuffer;
  private readonly materials: GPUBuffer;
  private readonly surfaces: readonly RenderSurface[];
  private readonly surfaceDescs: readonly SurfaceDesc[];
  private readonly materialSlots = new Map<string, number>();
  private materialCount: number;
  private visualCount: number;
  private generation = 1;

  /** Descriptions by body slot. Only motion, mass and inertia are kept up to date; positions are those at creation. */
  private readonly bodies: BodyDesc[];
  private readonly removed = new Set<number>();
  private readonly joints: LinkEnds[];
  private readonly springs: Pick<SpringDesc, 'bodyA' | 'bodyB' | 'mode'>[];
  private readonly masses: LinkMasses;
  /** Links made at run time, by slot, and slots whose link is gone for good. */
  private readonly madeJoints = new Set<number>();
  private readonly madeSprings = new Set<number>();
  private readonly freeJoints: number[] = [];
  private readonly freeSprings: number[] = [];
  private readonly motorSpeeds = new Map<number, number>();
  /** Something has been cut or torn, so that cloths may consist of several pieces. */
  private torn = false;
  private readonly worldBody: number;
  private readonly pool: SpawnPool;
  private liveBodies: number;

  /** What every body is made of, here and, as words of wgsl/impact.wgsl, on the GPU. */
  private readonly matters: BodyMatter[];
  private readonly matterWords: GPUBuffer;
  /** Radius of a sphere around every body. */
  private readonly sizes: number[];
  private watching = { picture: false, report: false };
  private heard: Impact[] = [];

  private solverParams: SolverParams;
  private paramsDirty = false;
  private readonly recentColors: number[] = [];
  private timings = 0;
  private tick = 0;
  private latest: SimStats;
  private growing = false;
  private full = false;
  private destroyed = false;
  /** Changes to links that wait for their kernels, in the order they were asked for. */
  private readonly edits: { needs: readonly Kernel[]; act: () => void }[] = [];
  /** Kernels that the first tick needs. */
  private readonly opening: readonly Kernel[];
  readonly ready: Promise<void>;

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
    await Promise.all([world.ready, compileNow([...world.engine.pickNeeds(), ...world.engine.stats.needs(), ...world.engine.links.needs()])]);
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
    this.timer = gpu.timestamps ? new PhaseTimer(device) : null;
    this.bodies = [...extended.bodies];
    this.joints = [...scene.joints];
    this.springs = [...scene.springs];
    this.masses = new LinkMasses(this.bodies, this.removed, this.joints, this.springs);
    this.worldBody = scene.bodies.length;
    const { caps, packed } = engine.buffers;
    this.pool = {
      firstBody: extended.bodies.length, firstCollider: packed.colliderCount, firstVisual: scene.visuals.length,
      size: caps.bodies - extended.bodies.length, used: 0, order: [], free: [],
    };
    this.liveBodies = scene.bodies.reduce((n, b) => n + (b.motion === 'dynamic' ? 1 : 0), 0);

    const make = (label: string, words: number): GPUBuffer => device.createBuffer({
      label, size: Math.max(16, words * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.posesPrev = make('posesPrev', caps.bodies * POSE_WORDS);
    this.posesCurr = make('posesCurr', caps.bodies * POSE_WORDS);
    for (const b of [this.posesPrev, this.posesCurr]) device.queue.writeBuffer(b, 0, packed.poses.f);

    this.visualCount = scene.visuals.length;
    const visuals = new Words(Math.max(1, this.visualCount) * VISUAL_WORDS);
    scene.visuals.forEach((v, i) => packVisual(visuals, i * VISUAL_WORDS, v));
    this.visuals = make('visuals', (this.visualCount + this.pool.size) * VISUAL_WORDS);
    if (this.visualCount > 0) device.queue.writeBuffer(this.visuals, 0, visuals.f);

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
      tick: 0, bodies: this.liveBodies, manifolds: 0, contacts: 0, pairs: 0, colors: 0, jacobiBodies: 0, overflow: false, maxPenetration: 0,
      maxJointError: 0, meanJointError: 0, kineticEnergy: 0, brokenJoints: 0, gpu: null,
    };
    this.render = this.renderView(groundHeight(scene));
    // A scene with a script blows wind from the first tick on.
    this.opening = [...engine.tickNeeds(), ...(scene.update ? engine.fields.needs() : [])];
    this.ready = compileNow(this.opening);
    this.ready.catch(() => {}); // for those who wait for it
  }

  get params(): Readonly<SolverParams> { return this.solverParams; }
  get bodyCount(): number { return this.liveBodies; }
  get stats(): SimStats { return this.latest; }
  /** Share of the kernels for the first tick that are compiled, 0..1. */
  get progress(): number { return this.opening.reduce((n, kernel) => n + (kernel.compiled ? 1 : 0), 0) / this.opening.length; }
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
    const { device, engine, timer } = this;
    // The first link of a scene without any, or the thousandth collider, may ask for a kernel that is still being compiled. Time waits for it.
    const needs = engine.tickNeeds();
    if (!areCompiled(needs)) {
      void compileNow(needs).catch(() => {});
      return;
    }
    const { buffers } = engine;
    const tick = ++this.tick;
    if (this.paramsDirty) {
      buffers.uploadParams();
      this.paramsDirty = false;
    }
    const bytes = buffers.paramWords.u[PARAMS.bodyCount]! * POSE_WORDS * 4;
    const enc = device.createCommandEncoder({ label: 'tick' });
    enc.copyBufferToBuffer(this.posesCurr, 0, this.posesPrev, 0, bytes);
    const fields = enc.beginComputePass({ label: 'fields' });
    engine.fields.encode(fields);
    fields.end();
    const timed = timer?.ready && tick % TIMING_EVERY === 0 ? timer : null;
    engine.encodeTick(enc, this.solverParams, timed);
    enc.copyBufferToBuffer(buffers.poses, 0, this.posesCurr, 0, bytes);
    const { impacts } = engine;
    if (this.watching.report) impacts?.encodeReport(enc, tick);
    if (tick % STATS_EVERY === 0) engine.stats.encode(enc, engine.slot, tick, this.followed);
    timed?.resolve(enc);
    device.queue.submit([enc.finish()]);

    void impacts?.collect().then((list) => { if (this.watching.report) this.hear(list); });
    void timed?.collect().then((gpu) => { if (gpu) this.latest = { ...this.latest, gpu: this.averaged(gpu) }; });
    void engine.stats.collect().then((m) => { if (m && this.engine === engine) this.receive(m); });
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
      if (!wanted() || engine.impacts) pass.destroy();
      else engine.impacts = pass;
    } else if (!wanted() && engine.impacts) {
      engine.impacts.destroy();
      engine.impacts = null;
    }
  }

  private hear(list: readonly RawImpact[]): void {
    const side = (body: number): ImpactSide => ({
      body, matter: this.matters[body]?.matter ?? 'none', size: this.sizes[body] ?? 0, mass: this.isDynamic(body) ? this.bodies[body]!.mass : 0,
    });
    for (const { bodyA, bodyB, ...rest } of list) this.heard.push({ ...rest, a: side(bodyA), b: side(bodyB) });
    if (this.heard.length > MOST_IMPACTS) this.heard.splice(0, this.heard.length - MOST_IMPACTS);
  }

  private receive(m: Measurement): void {
    const c = m.counters;
    const droppedPairs = c[CNT.PAIRS_DROPPED]!, droppedManifolds = c[CNT.MANIFOLDS_DROPPED]!;
    this.latest = {
      tick: m.tick, bodies: this.liveBodies, manifolds: c[CNT.MANIFOLDS]!, contacts: c[CNT.CONTACTS]!, pairs: c[CNT.PAIRS_BOX]! + c[CNT.PAIRS_OTHER]!,
      colors: c[CNT.COLORS]!, jacobiBodies: c[CNT.JACOBI]!, overflow: droppedPairs + droppedManifolds > 0, maxPenetration: m.maxPenetration,
      maxJointError: m.maxJointError, meanJointError: m.meanJointError, kineticEnergy: m.kineticEnergy, brokenJoints: m.brokenJoints, gpu: this.latest.gpu,
    };
    this.watched = m.positions;
    this.setLimit(c[CNT.COLORS]!);
    if (m.brokenJoints > 0) this.torn = true;
    if (areCompiled(this.engine.links.needs())) void this.masses.follow(m.brokenJoints, this.engine.links);
    if (this.latest.overflow && !this.growing && !this.full) void this.grow(droppedPairs, droppedManifolds);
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
  private async grow(droppedPairs: number, droppedManifolds: number): Promise<void> {
    const { caps } = this.engine.buffers;
    const room = (now: number, dropped: number): number => (dropped > 0 ? Math.ceil(now * 1.5 + dropped * 2) : now);
    const next = growCapacities(caps, { pairs: room(caps.pairs, droppedPairs), manifolds: room(caps.manifolds, droppedManifolds) }, bindingLimit(this.device));
    if (next.pairs === caps.pairs && next.manifolds === caps.manifolds) {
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
    const from = old.buffers.paramWords.u, to = engine.buffers.paramWords.u;
    for (const at of [PARAMS.bodyCount, PARAMS.colliderCount, PARAMS.bvhLeafCount, PARAMS.jointCount, PARAMS.springCount, PARAMS.colorLimit]) to[at] = from[at]!;
    for (let at: number = PARAMS.grabBody; at < PARAMS.adjExcludeOffsets; at++) to[at] = from[at]!;
    to.set(from.subarray(PARAMS.grabTarget, PARAMS.grabTarget + 3), PARAMS.grabTarget);
    packParams(engine.buffers.paramWords, this.solverParams);
    engine.buffers.uploadParams();
    engine.buffers.uploadStaticAdjacency(this.joints, this.springs);
    engine.adopt(old);
    engine.links.settleExclusions();
    this.engine = engine;
    this.generation++;
    old.destroy();
    void this.listen(engine);
  }

  // ------------------------------------------------------------------------------------------------------------------ handling

  async pick(origin: Vec3, direction: Vec3): Promise<PickHit | null> {
    const length = Math.hypot(...direction);
    if (this.destroyed || !(length > 0)) return null;
    const unit: Vec3 = [direction[0] / length, direction[1] / length, direction[2] / length];
    // The engine may be replaced meanwhile, but not its kernels.
    await compileNow(this.engine.pickNeeds());
    if (this.destroyed) return null;
    this.flushParams();
    this.engine.refreshTree();
    const [solid, skin] = await Promise.all([this.engine.rays.cast(origin, unit), this.engine.surfacePicker.cast(origin, unit, 1e6)]);
    // Cloth vertices are spheres just outside the skin, so the two agree to within a radius wherever both are hit.
    const hit = !solid || (skin && skin.distance < solid.distance) ? skin : solid;
    return hit && { ...hit, dynamic: this.isDynamic(hit.body) };
  }

  grab(body: number, local: Vec3, target: Vec3): void {
    if (!this.isDynamic(body)) return;
    const { u, f } = this.engine.buffers.paramWords;
    // Pulling one link of a chain or one vertex of a cloth has to move all that hangs on it, so the spring is made for the
    // mass of the whole assembly. The limits keep a light body from being torn off by the force meant for a heavy one.
    const own = this.bodies[body]!.mass;
    const mass = Math.min(this.assembly(body).reduce((sum, i) => sum + this.bodies[i]!.mass, 0), 2000 * own);
    const omega = 2 * Math.PI * GRAB_FREQUENCY;
    u[PARAMS.grabBody] = body;
    f[PARAMS.grabStiffness] = mass * omega * omega;
    f[PARAMS.grabDamping] = 2 * mass * omega;
    f[PARAMS.grabMaxForce] = Math.max(400 * own, 40 * mass);
    f.set(local, PARAMS.grabAnchor);
    this.moveGrab(target);
  }

  moveGrab(target: Vec3): void {
    this.engine.buffers.paramWords.f.set(target, PARAMS.grabTarget);
    this.paramsDirty = true;
  }

  releaseGrab(): void {
    this.engine.buffers.paramWords.u[PARAMS.grabBody] = NONE;
    this.paramsDirty = true;
  }

  field(event: FieldEvent): void { this.engine.fields.add(event); }

  setMotorSpeed(joint: number, speed: number): void {
    if (this.motorSpeeds.get(joint) === speed || !(joint >= 0 && joint < this.joints.length)) return;
    this.motorSpeeds.set(joint, speed);
    this.device.queue.writeBuffer(this.engine.buffers.joints, (joint * JOINT_WORDS + JOINT.motorSpeed) * 4, new Float32Array([speed]));
  }

  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void {
    if (!this.bodies[body] || this.removed.has(body)) return;
    const { velocities } = this.engine.buffers;
    this.device.queue.writeBuffer(velocities, body * VELOCITY_WORDS * 4, new Float32Array(linVel));
    if (angVel) this.device.queue.writeBuffer(velocities, (body * VELOCITY_WORDS + 4) * 4, new Float32Array(angVel));
    this.engine.invalidateTree();
  }

  // ------------------------------------------------------------------------------------------------------------------- editing

  spawn(spec: SpawnSpec): number {
    const { pool } = this;
    const slot = this.takeSlot();
    if (slot < 0) return -1;
    const body = pool.firstBody + slot, collider = pool.firstCollider + slot, visual = pool.firstVisual + slot;
    const { shape } = spec;
    const { volume, moments } = solidProperties(shape);
    const density = spec.density ?? 1000, friction = spec.friction ?? 0.6;
    const desc: BodyDesc = {
      pos: spec.pos, rot: spec.rot ?? [0, 0, 0, 1], linVel: spec.linVel ?? [0, 0, 0], angVel: spec.angVel ?? [0, 0, 0], motion: 'dynamic',
      mass: density * volume, inertia: [density * moments[0], density * moments[1], density * moments[2]], gravityScale: 1,
    };
    const solid: ColliderDesc = {
      body, shape, pos: [0, 0, 0], rot: [0, 0, 0, 1], frictionStatic: friction, frictionDynamic: friction, group: 1, mask: 0xffff, family: 0,
    };
    this.bodies[body] = desc;
    this.removed.delete(body);
    this.liveBodies++;

    const { buffers } = this.engine;
    const { queue } = this.device;
    const pose = new Float32Array(POSE_WORDS), velocity = new Float32Array(VELOCITY_WORDS);
    packPose(pose, 0, desc.pos, desc.rot);
    packVelocity(velocity, 0, desc.linVel, desc.angVel);
    for (const b of [buffers.poses, this.posesPrev, this.posesCurr]) queue.writeBuffer(b, body * POSE_WORDS * 4, pose);
    queue.writeBuffer(buffers.velocities, body * VELOCITY_WORDS * 4, velocity);
    const write = (target: GPUBuffer, index: number, words: number, pack: (w: Words) => void): void => {
      const w = new Words(words);
      pack(w);
      queue.writeBuffer(target, index * words * 4, w.f);
    };
    write(buffers.bodies, body, BODY_WORDS, (w) => packBody(w, 0, desc, boundingRadius(solid)));
    write(buffers.colliders, collider, COLLIDER_WORDS, (w) => packCollider(w, 0, solid));
    const look: MaterialDesc = spec.material ?? { color: [0.75, 0.72, 0.66] };
    const material = this.addMaterial(look);
    this.matters[body] = { matter: matterOf(look, density), material };
    this.sizes[body] = boundingRadius(solid);
    queue.writeBuffer(this.matterWords, body * 4, new Uint32Array([matterWord(this.matters[body])]));
    write(this.visuals, visual, VISUAL_WORDS, (w) => packVisual(w, 0, { body, shape, pos: [0, 0, 0], rot: [0, 0, 0, 1], material }));

    const { u } = buffers.paramWords;
    u[PARAMS.bodyCount] = pool.firstBody + pool.used;
    u[PARAMS.colliderCount] = pool.firstCollider + pool.used;
    u[PARAMS.bvhLeafCount] = nextPow4(u[PARAMS.colliderCount]!);
    this.visualCount = pool.firstVisual + pool.used;
    this.paramsDirty = true;
    this.engine.invalidateTree();
    return body;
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
    const desc = this.bodies[body];
    if (!desc || body === this.worldBody || this.removed.has(body)) return;
    if (this.scene.colliders.some((c) => c.body === body && c.shape.type === 'plane')) return;
    if (!isParticle(desc)) this.takeOut([body]);
    else if (!this.torn) this.takeOut(this.softPiece(body));
    else {
      void this.engine.links.readBroken(0, this.springs.length).then((broken) => {
        if (broken && !this.destroyed && !this.removed.has(body)) this.takeOut(this.softPiece(body, new Set(broken.springs)));
      });
    }
  }

  private takeOut(bodies: readonly number[]): void {
    const { pool } = this;
    for (const i of bodies) {
      this.bury(i);
      const slot = i - pool.firstBody;
      if (slot < 0) continue;
      pool.order.splice(pool.order.indexOf(slot), 1);
      pool.free.push(slot);
    }
    this.reap();
    this.eraseTriangles(new Set(bodies));
  }

  cut(a: Vec3, b: Vec3, c: Vec3): void {
    this.torn = true;
    this.edit([], ({ links }) => {
      this.flushParams();
      links.cut(a, b, c);
    });
  }

  link(a: PickHit, b: PickHit | null, kind: 'ball' | 'weld' | 'rope' | 'spring'): number {
    const bodyA = a.body, bodyB = b && b.body >= 0 ? b.body : this.worldBody;
    const at: Vec3 = b ? (b.body >= 0 ? b.local : b.point) : a.point;
    const descA = this.bodies[bodyA], descB = this.bodies[bodyB];
    if (!descA || !descB || bodyA === bodyB || (!this.isDynamic(bodyA) && !this.isDynamic(bodyB))) return -1;
    if (this.removed.has(bodyA) || this.removed.has(bodyB)) return -1;
    const { buffers: { caps }, solver } = this.engine;
    const { queue } = this.device;
    const h = this.solverParams.dt / this.solverParams.substeps;
    const take = (free: number[], count: number, capacity: number): number => free.pop() ?? (count < capacity ? count : -1);

    let index: number, write: (engine: Engine) => void;
    if (kind === 'ball' || kind === 'weld') {
      index = take(this.freeJoints, this.joints.length, caps.joints);
      if (index < 0) return -1;
      const rigid = kind === 'weld' && !isParticle(descA) && !isParticle(descB);
      const joint: JointDesc = {
        bodyA, bodyB, anchorA: a.local, anchorB: at, frameA: [0, 0, 0, 1], frameB: [0, 0, 0, 1], linear: [true, true, true],
        angular: { type: rigid ? 'fixed' : 'free' }, linearStiffness: Infinity, angularStiffness: Infinity, breakForce: Infinity, breakTorque: Infinity,
        collide: kind === 'ball',
      };
      this.joints[index] = joint;
      this.madeJoints.add(index);
      this.masses.made('joints', index);
      const w = new Words(JOINT_WORDS);
      packJoint(w, 0, joint, this.bodies, h, this.masses.find()[index]!);
      write = ({ buffers, links }) => {
        queue.writeBuffer(buffers.joints, index * JOINT_WORDS * 4, w.f);
        links.attachJoint(index);
      };
    } else {
      index = take(this.freeSprings, this.springs.length, caps.springs);
      if (index < 0) return -1;
      // The spring is matched to what hangs on it: about 1.5 Hz, lightly damped.
      const inverse = (i: number): number => (this.isDynamic(i) ? 1 / this.assembly(i).reduce((sum, k) => sum + this.bodies[k]!.mass, 0) : 0);
      const mass = 1 / (inverse(bodyA) + inverse(bodyB)), omega = 2 * Math.PI * 1.5;
      const spring: SpringDesc = {
        bodyA, bodyB, anchorA: a.local, anchorB: at, rest: 1, mode: kind, stiffness: mass * omega * omega, damping: 0.2 * mass * omega, breakForce: Infinity,
        radius: 0.018, material: this.addMaterial(kind === 'rope' ? { color: [0.78, 0.68, 0.5], roughness: 0.9 } : { color: [0.55, 0.57, 0.6], roughness: 0.35, metalness: 0.9 }),
      };
      this.springs[index] = spring;
      this.madeSprings.add(index);
      this.masses.made('springs', index);
      const w = new Words(SPRING_WORDS);
      packSpring(w, 0, spring, this.bodies, h, this.masses.find()[this.joints.length + index]!);
      write = ({ buffers, links }) => {
        queue.writeBuffer(buffers.springs, index * SPRING_WORDS * 4, w.f);
        links.attachSpring(index);
      };
    }
    this.edit(solver.linkNeeds(kind === 'ball' || kind === 'weld' ? 'joints' : 'springs'), (engine) => {
      const { buffers, links } = engine, { u } = buffers.paramWords;
      write(engine);
      u[PARAMS.jointCount] = this.joints.length;
      u[PARAMS.springCount] = this.springs.length;
      this.paramsDirty = true;
      buffers.uploadStaticAdjacency(this.joints, this.springs);
      this.flushParams();
      links.settleExclusions();
      links.weigh(this.masses.find());
    });
    return index;
  }

  // ------------------------------------------------------------------------------------------------------------------ the rest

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
    this.timer?.destroy();
    this.surfaces.forEach(destroySurface);
    for (const b of [this.posesPrev, this.posesCurr, this.visuals, this.materials, this.matterWords]) b.destroy();
  }

  private isDynamic(body: number): boolean { return this.bodies[body]?.motion === 'dynamic' && !this.removed.has(body); }

  /** Changes links on the GPU: at once if the kernels are there, otherwise when they are, and always in the order of the calls. */
  private edit(more: readonly Kernel[], act: (engine: Engine) => void): void {
    const needs = [...this.engine.links.needs(), ...more];
    if (this.edits.length === 0 && areCompiled(needs)) {
      act(this.engine);
      return;
    }
    this.edits.push({ needs, act: () => act(this.engine) });
    compileNow(needs).then(() => {
      while (!this.destroyed && this.edits[0] && areCompiled(this.edits[0].needs)) this.edits.shift()!.act();
    }, () => {});
  }

  /** Breaks the links of bodies that are gone and tells the others what they carry now. */
  private reap(): void {
    this.edit([], ({ links }) => {
      links.reap();
      links.weigh(this.masses.find());
    });
  }

  private flushParams(): void {
    if (!this.paramsDirty) return;
    this.engine.buffers.uploadParams();
    this.paramsDirty = false;
  }

  private takeSlot(): number {
    const { pool } = this;
    if (pool.size === 0) return -1;
    let slot = pool.free.pop();
    if (slot === undefined && pool.used < pool.size) slot = pool.used++;
    if (slot === undefined) {
      slot = pool.order.shift()!;
      const body = pool.firstBody + slot;
      const linked = [...this.madeJoints].some((i) => touches(this.joints[i]!, body)) || [...this.madeSprings].some((i) => touches(this.springs[i]!, body));
      this.bury(body);
      if (linked) this.reap();
    }
    pool.order.push(slot);
    return slot;
  }

  /** Marks a body as dead: the broadphase, the solver and the renderer pass over it from now on. */
  private bury(body: number): void {
    const desc = this.bodies[body]!;
    if (desc.motion === 'dynamic') this.liveBodies--;
    this.removed.add(body);
    const { buffers } = this.engine;
    if (buffers.paramWords.u[PARAMS.grabBody] === body) this.releaseGrab();
    this.device.queue.writeBuffer(buffers.bodies, (body * BODY_WORDS + BODY.flags) * 4, new Uint32Array([bodyFlags(desc) | BF.DEAD]));
    for (const [kind, made, links, free] of [['joints', this.madeJoints, this.joints, this.freeJoints], ['springs', this.madeSprings, this.springs, this.freeSprings]] as const) {
      for (const i of made) {
        if (!touches(links[i]!, body)) continue;
        made.delete(i);
        free.push(i);
        this.masses.freed(kind, i);
      }
    }
    this.engine.invalidateTree();
  }

  /** Draws the triangles of removed vertices as nothing. */
  private eraseTriangles(gone: ReadonlySet<number>): void {
    this.surfaceDescs.forEach((desc, s) => {
      const { triangles } = desc;
      if (!triangles.some((v) => gone.has(v))) return;
      const left = triangles.slice();
      for (let t = 0; t < left.length; t += 3) {
        const corners = [left[t]!, left[t + 1]!, left[t + 2]!];
        if (corners.some((v) => this.removed.has(v))) left.fill(left[t]!, t, t + 3);
      }
      this.device.queue.writeBuffer(this.surfaces[s]!.triangles, 0, left);
    });
  }

  /** All dynamic bodies connected to this one through joints, springs and tetrahedra. */
  private assembly(body: number): number[] { return this.connected(body, () => true); }

  /** The cloth or soft body a vertex belongs to, as far as it still hangs together without the `torn` springs. */
  private softPiece(body: number, torn?: ReadonlySet<number>): number[] {
    return this.connected(body, (i, tag) => tag !== ADJ.JOINT && isParticle(this.bodies[i]!), torn);
  }

  private connected(start: number, follow: (body: number, tag: number) => boolean, torn?: ReadonlySet<number>): number[] {
    const { liveTets } = this.engine.buffers.packed;
    const { offsets, entries } = buildStaticAdjacency(this.bodies.length, this.joints, this.springs, liveTets);
    const seen = new Set([start]);
    const list = [start];
    for (const i of list) {
      for (let e = offsets[i]!; e < offsets[i + 1]!; e++) {
        const tag = entries[e]! >>> ADJ.TAG_SHIFT, index = entries[e]! & ADJ.INDEX_MASK;
        if (tag !== ADJ.TET && (this.masses.isGone(tag === ADJ.JOINT ? 'joints' : 'springs', index) || (tag === ADJ.SPRING && torn?.has(index)))) continue;
        const link = tag === ADJ.JOINT ? this.joints[index]! : tag === ADJ.SPRING ? this.springs[index]! : null;
        for (const other of link ? [link.bodyA, link.bodyB] : liveTets[index]!.bodies) {
          if (seen.has(other) || !this.isDynamic(other) || !follow(other, tag)) continue;
          seen.add(other);
          list.push(other);
        }
      }
    }
    return list;
  }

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
      get visualCount() { return world.visualCount; },
      materials: this.materials,
      get materialCount() { return world.materialCount; },
      get bodyInfo() { return world.engine.solver.bodyInfo; },
      surfaces: this.surfaces,
      get springs() { return world.engine.buffers.springs; },
      get springCount() { return world.springs.length; },
      get contacts() {
        const { manifolds, counters } = world.engine.buffers;
        return { manifolds: manifolds[world.engine.slot], counters };
      },
      get joints() { return { buffer: world.engine.buffers.joints, count: world.joints.length }; },
      get bvh() {
        const { bvh, leaves, colliders, paramWords: { u } } = world.engine.buffers;
        return { nodes: bvh, leaves, colliders, leafCount: u[PARAMS.bvhLeafCount]!, colliderCount: u[PARAMS.colliderCount]! };
      },
      get impacts() { return world.engine.impacts && { buffer: world.engine.impacts.list, capacity: IMPACT_CAPACITY }; },
      groundY,
    };
  }
}

const matterWord = ({ matter, material }: BodyMatter): number => (matterCode(matter) << 12) | (material < 0 ? 0xfff : Math.min(material, 0xffe));

const touches = (link: Pick<JointDesc, 'bodyA' | 'bodyB'>, body: number): boolean => link.bodyA === body || link.bodyB === body;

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
