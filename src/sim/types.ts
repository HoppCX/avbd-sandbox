// What the app, UI and renderer may rely on, whichever solver is running underneath.
import type { MaterialDesc, SceneDesc, SolverParams, SpawnSpec, Vec3 } from '../scene/types.ts';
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
  /** Height of the visible ground plane, or null for none. */
  readonly groundY: number | null;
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
  setParams(patch: Partial<SolverParams>): void;
  /** Records and submits one tick (params.substeps substeps). */
  step(): void;
  pick(origin: Vec3, direction: Vec3): Promise<PickHit | null>;
  /** Soft spring between a point on a body and a world target. */
  grab(body: number, local: Vec3, target: Vec3): void;
  moveGrab(target: Vec3): void;
  releaseGrab(): void;
  /** Returns the body index. Recycles the oldest spawned body when headroom runs out. */
  spawn(spec: SpawnSpec): number;
  addMaterial(material: MaterialDesc): number;
  remove(body: number): void;
  field(event: FieldEvent): void;
  /** Breaks springs and joints whose segment crosses the triangle (a, b, c). */
  cut(a: Vec3, b: Vec3, c: Vec3): void;
  /** Joins two picked points; null for b anchors a to the world. Returns the joint or spring index, -1 if full or pointless. */
  link(a: PickHit, b: PickHit | null, kind: 'ball' | 'weld' | 'rope' | 'spring'): number;
  setMotorSpeed(joint: number, speed: number): void;
  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void;
  /**
   * Who wants to know about impacts: the picture, which reads render.impacts, or the processor, which calls takeImpacts. The world looks for none until
   * it is asked to; the list appears a moment later, when its kernels are compiled.
   */
  watchImpacts?(wanted: { picture: boolean; report: boolean }): void;
  /** What happened since the last call, a few frames late. */
  takeImpacts?(): readonly Impact[];
  /** Brings render.bvh up to the latest poses. Call before frames that trace rays or draw the tree. Absent where there is no tree. */
  refreshTree?(): void;
  /** Tests and tools only: waits for the GPU and copies the state back. */
  readState(): Promise<{ poses: Float32Array; velocities: Float32Array }>;
  destroy(): void;
}
