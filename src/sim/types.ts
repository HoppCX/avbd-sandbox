// What the app, UI and renderer may rely on, whichever solver is running underneath.
import type { BodyDesc, ColliderDesc, JointDesc, MaterialDesc, Quat, SceneDesc, SolverParams, SpawnSpec, SpringDesc, Vec3 } from '../scene/types.ts';
import type { Matter } from './matter.ts';

/** GPU resources the renderer draws from. Everything here is read-only for the renderer. */
export interface RenderWorld {
  /** Bumped when any buffer below is replaced; the renderer then rebuilds bind groups. */
  readonly generation: number;
  /** Pose[] (32 B each) at the start and end of the latest tick, for interpolation. */
  readonly posesPrev: GPUBuffer;
  readonly posesCurr: GPUBuffer;
  readonly bodyCapacity: number;
  /** Body[] (wgsl types), for BF_DEAD and masses. */
  readonly bodies: GPUBuffer;
  /** VisualInstance[], see docs/ARCHITECTURE.md "Render data". */
  readonly visuals: GPUBuffer;
  readonly visualCount: number;
  /** Material[], see the same section. */
  readonly materials: GPUBuffer;
  readonly materialCount: number;
  /** Per body vec4f: speed (m/s), load (contact + joint force / weight), solver colour, constraint error (m). */
  readonly bodyInfo: GPUBuffer;
  readonly surfaces: readonly RenderSurface[];
  /** Spring[]; drawn when radius > 0 and not broken. */
  readonly springs: GPUBuffer | null;
  readonly springCount: number;
  /** Latest contacts, for the overlay. Null in worlds that do not have them. */
  readonly contacts: { manifolds: GPUBuffer; counters: GPUBuffer } | null;
  /** Joint[], for the joint overlay. Omit or null when the world has none. */
  readonly joints?: { readonly buffer: GPUBuffer; readonly count: number } | null;
  /** Broadphase tree, for the ray-traced lighting mode and the BVH overlay. */
  readonly bvh: { nodes: GPUBuffer; leaves: GPUBuffer; colliders: GPUBuffer; leafCount: number; colliderCount: number } | null;
  /** The records of all hulls (packHull in src/math/hull.ts), as array<vec4f>; an instance says where its own begins. Null in worlds that never have any. */
  readonly hulls?: GPUBuffer | null;
  /** Height of the visible ground plane, or null for none. */
  readonly groundY: number | null;
  /** Ticks simulated so far, the length of one, and gravity downwards in m/s^2. Absent where nothing is thrown up. */
  readonly clock?: { readonly tick: number; readonly tickSeconds: number; readonly gravity: number };
  /**
   * Impact[] (wgsl/impact.wgsl), rewritten every tick with what struck or gave way in it; most entries are empty. Null while nobody has asked for it
   * with SimWorld.watchImpacts, or where the world has none.
   */
  readonly impacts?: { readonly buffer: GPUBuffer; readonly capacity: number } | null;
}

export interface RenderSurface {
  /** Triples of body indices, u32. */
  readonly triangles: GPUBuffer;
  readonly triangleCount: number;
  /** Three spring indices per triangle, or null. */
  readonly tearSprings: GPUBuffer | null;
  readonly uvs: GPUBuffer | null;
  /** SurfaceDesc.size: metres that the UVs 0..1 span. */
  readonly size?: readonly [number, number] | undefined;
  readonly material: number;
  readonly doubleSided: boolean;
}

export interface PickHit {
  body: number;
  /** -1 when the ray hit the skin of a cloth or soft body; `body` is then the nearest vertex. */
  collider: number;
  point: Vec3;
  normal: Vec3;
  distance: number;
  /** Hit point in the body frame. */
  local: Vec3;
  dynamic: boolean;
  /** Orientation of the body, where the world tells it. */
  rotation?: Quat;
}

export type LinkKind = 'ball' | 'hinge' | 'weld' | 'rope' | 'spring';

/** The solid that a pick has hit. */
export interface Part {
  readonly collider: ColliderDesc;
  /** As it was made; the pose is an old one. */
  readonly body: BodyDesc;
  readonly material: MaterialDesc;
  /** The body has no other part, so it can be made again with spawn(). */
  readonly alone: boolean;
  /** Made at run time. */
  readonly added: boolean;
}

/** Two bodies that struck each other, a joint that broke, a thread or rope that tore or was cut. */
export type ImpactKind = 'hit' | 'break' | 'tear';
export interface ImpactSide {
  body: number;
  matter: Matter;
  /** Radius of a sphere around the body, metres; 0 for the ground and other planes. */
  size: number;
  /** kg, 0 for what does not move. */
  mass: number;
}
export interface Impact {
  tick: number;
  kind: ImpactKind;
  point: Vec3;
  /** Of the surface, from a towards b. */
  normal: Vec3;
  /** Of approach, m/s. */
  speed: number;
  /** N s */
  impulse: number;
  /** J taken out of the motion, or set free by what broke. */
  energy: number;
  /** Velocity of the place. */
  drift: Vec3;
  /** Speed along the surface, m/s. */
  slide: number;
  /** Radius of the area that touched, metres. */
  reach: number;
  a: ImpactSide;
  b: ImpactSide;
}

export type FieldKind = 'blast' | 'attract' | 'vortex' | 'wind';
export interface FieldEvent {
  kind: FieldKind;
  center: Vec3;
  radius: number;
  /** Velocity change at the centre, m/s (mass independent). */
  strength: number;
  direction?: Vec3;
}

export interface SimStats {
  tick: number;
  bodies: number;
  manifolds: number;
  contacts: number;
  pairs: number;
  colors: number;
  jacobiBodies: number;
  /** Set when a buffer filled up and work was skipped. */
  overflow: boolean;
  /** Metres. */
  maxPenetration: number;
  maxJointError: number;
  meanJointError: number;
  kineticEnergy: number;
  brokenJoints: number;
  /** GPU milliseconds per phase of the latest measured tick; null without timestamp queries. */
  gpu: Partial<Record<GpuPhase, number>> | null;
  /** Lab only: milliseconds of processor time per tick, all solvers together. */
  cpuMs?: number;
}

export type GpuPhase = 'broadphase' | 'narrowphase' | 'coloring' | 'init' | 'primal' | 'dual' | 'finish';

/** Things a world may be unable to do. */
export type SimOperation = 'spawn' | 'addMaterial' | 'remove' | 'field' | 'cut' | 'link' | 'setMotorSpeed';

/** What the mouse spring holds. */
export interface Held {
  readonly body: number;
  /** kg, of everything that hangs together with it. */
  readonly mass: number;
  readonly rotation: Quat;
  /** World position of the held point. */
  readonly point: Vec3;
  /** N, and as a share of the most the spring gives. */
  readonly force: number;
  readonly strain: number;
}

/** A point between two actions, see Past.mark(). */
export interface Mark { readonly tick: number }

/**
 * The last seconds of a world. While one of them is on show the world stands still, picks and draws as it was then. The next step or edit goes on
 * from there: the later ticks are forgotten, and everything that had broken, appeared or gone since is as it was. Solver parameters are not
 * part of the past, so the same moment can be solved again in another way.
 */
export interface Past {
  /** Oldest and latest tick that can be shown. */
  readonly first: number;
  readonly last: number;
  /** The moment on show, in ticks and fractions of them, or null in the present. */
  readonly at: number | null;
  /** Where that lies between render.posesPrev and render.posesCurr. */
  readonly alpha: number;
  show(at: number): void;
  /** Goes on from the moment on show, or rather from the end of the tick it falls into. Returns that tick. */
  resume(): number;
  /** Remembers this very moment, between two edits even while nothing runs. */
  mark(): Mark;
  /** Whether a mark can still be reached: not yet forgotten, nor in a future that has been given up. */
  holds(mark: Mark): boolean;
  /** Goes back to a mark and on from there. False when it is out of reach. */
  revert(mark: Mark): boolean;
}

/** A whole world at one moment. Everything stands in the slot in which the world has it; src/scene/serial-freeze.ts makes a scene of it. */
export interface Snapshot extends Readonly<Pick<SceneDesc, 'colliders' | 'visuals' | 'materials' | 'tets' | 'bends' | 'surfaces' | 'follow' | 'spawnHeadroom'>> {
  /** As they were made: poses and velocities are only those of the beginning. */
  readonly bodies: readonly BodyDesc[];
  readonly removed: ReadonlySet<number>;
  /** Pose and Velocity of docs/ARCHITECTURE.md, 8 and 12 numbers per body. */
  readonly poses: Float32Array;
  readonly velocities: Float32Array;
  /** As they are now, null where one is broken or gone. */
  readonly joints: readonly (JointDesc | null)[];
  readonly springs: readonly (SpringDesc | null)[];
  readonly params: Readonly<SolverParams>;
}

export interface SimWorld {
  /** Operations this world does not offer; calling one throws. Absent when it offers all of them. */
  readonly unsupported?: ReadonlySet<SimOperation>;
  readonly scene: SceneDesc;
  /** Can be drawn as soon as the world exists, with the bodies where the scene puts them. */
  readonly render: RenderWorld;
  /** Resolves when time may run: the solver is compiled. Rejects if that fails. step() does nothing before. */
  readonly ready: Promise<void>;
  /** How far the way there is, 0..1. */
  readonly progress: number;
  readonly params: Readonly<SolverParams>;
  /** Live dynamic bodies. */
  readonly bodyCount: number;
  readonly stats: SimStats;
  /** Where the bodies were that the camera follows (scene/shots.ts), when `stats` was measured. Empty before that. */
  readonly watched?: ReadonlyMap<number, Vec3>;
  /** GPU time of the latest measured tick in milliseconds, null or absent where it cannot be measured. */
  readonly tickMs?: number | null;
  /** And how they were turned. */
  readonly watchedTurns?: ReadonlyMap<number, Quat>;
  setParams(patch: Partial<SolverParams>): void;
  /** Time has to wait a moment, because something new in the world needs a kernel that is still being compiled. step() does nothing then. */
  readonly pending?: boolean;
  /** Records and submits one tick (params.substeps substeps). */
  step(): void;
  /** `except`: a body to look through. `from`: the ray is given in the frame of this body, wherever that is by now. */
  pick(origin: Vec3, direction: Vec3, except?: number, from?: number): Promise<PickHit | null>;
  /** Soft spring between a point on a body and a world target. */
  /** Returns false if there is no such body now, or none that can be moved. */
  grab(body: number, local: Vec3, target: Vec3): boolean;
  moveGrab(target: Vec3): void;
  releaseGrab(): void;
  /** Turns the grabbed body this way and keeps it so; null lets it swing. */
  turnGrab?(rotation: Quat | null): void;
  /** A few frames old. Null while nothing is held, or nothing is known about it yet. */
  readonly held?: Held | null;
  /** Returns the body index. Recycles the oldest spawned body when headroom runs out. */
  spawn(spec: SpawnSpec): number;
  addMaterial(material: MaterialDesc): number;
  remove(body: number): void;
  field(event: FieldEvent): void;
  /** Breaks springs and joints whose segment crosses the triangle (a, b, c). */
  cut(a: Vec3, b: Vec3, c: Vec3): void;
  /**
   * Joins two picked points; null for b anchors a to the world. Bodies stay where they are: a ball joint sits at the point on b, a hinge at the one on
   * a and turns about the normal there. A joint breaks above `strength`, N. Returns the joint or spring index, -1 if full or pointless.
   */
  link(a: PickHit, b: PickHit | null, kind: LinkKind, strength?: number): number;
  /** Takes a joint apart that link() has made. */
  unlink?(joint: number): void;
  /** Whether a joint still holds, as far as is known: what breaks in the world is heard of a few frames later. */
  isLinked?(joint: number): boolean;
  /** What `collider` of a pick is. Null for planes and skins. Absent where bodies cannot be made. */
  part?(collider: number): Part | null;
  /** Puts a body somewhere else, and with it all that hangs on it as one rigid piece, at rest. Takes a few frames. Absent where bodies cannot be made. */
  move?(body: number, pos: Vec3, rot: Quat): Promise<void>;
  setMotorSpeed(joint: number, speed: number): void;
  /** Lengthens a rope or a rod at this speed, m/s, or shortens it. */
  setReelSpeed?(spring: number, speed: number): void;
  /** SolverParams.wind from now on, as a deed of the scene's script: unlike setParams() it is undone when the world goes back to before it. */
  setWind?(wind: Vec3): void;
  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void;
  /**
   * Who wants to know about impacts: the picture, which reads render.impacts, or the processor, which calls takeImpacts. The world looks for none until
   * it is asked to; the list appears a moment later, when its kernels are compiled.
   */
  watchImpacts?(wanted: { picture: boolean; report: boolean }): void;
  /** Called while a tick is recorded, after its last pass, for whoever has to read render.impacts in time. */
  onTick?: ((enc: GPUCommandEncoder) => void) | null;
  /** What happened since the last call, a few frames late. */
  takeImpacts?(): readonly Impact[];
  /** Absent in worlds that cannot go back. */
  readonly past?: Past;
  /** Brings render.bvh up to the latest poses. Call before frames that trace rays or draw the tree. Absent where there is no tree. */
  refreshTree?(): void;
  /**
   * Everything about the moment at which it is called. The copy is taken in passing on the graphics card and arrives a few frames later; nothing waits
   * for it. Null if the world is gone by then. Absent in worlds that cannot be saved.
   */
  snapshot?(): Promise<Snapshot | null>;
  /** Tests and tools only: waits for the GPU and copies the state back. */
  readState(): Promise<{ poses: Float32Array; velocities: Float32Array }>;
  destroy(): void;
}
