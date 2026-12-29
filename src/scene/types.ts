// The scene contract. A SceneDesc is plain data: every solver (GPU, CPU reference, lab baselines) and the
// renderer consume the same description. Units are SI: metres, kilograms, seconds, newtons, radians. +Y is up.
import type { FieldEvent } from '../sim/types.ts';

export type Vec3 = [number, number, number];
/** x, y, z, w */
export type Quat = [number, number, number, number];

/** Collision primitives. Capsules run along local Y. A plane is y <= 0 in its local frame (normal +Y), static only. */
export type Shape =
  | { type: 'box'; half: Vec3 }
  | { type: 'sphere'; radius: number }
  | { type: 'capsule'; radius: number; halfLength: number }
  | { type: 'plane' };

/** Render-only shapes, used when what you see is not what collides (a torus over a ring of capsules). */
export type VisualShape =
  | Shape
  | { type: 'cylinder'; radius: number; halfLength: number }
  /** Torus in the local XZ plane, axis +Y. */
  | { type: 'torus'; radius: number; tube: number };

export interface MaterialDesc {
  /** Linear-light RGB would be ambiguous here, so colours are sRGB in 0..1. */
  color: Vec3;
  roughness?: number; // default 0.6
  metalness?: number;
  /** Share of the light that passes through a thin surface. */
  sheer?: number; // default 0
  emissive?: number; // default 0, multiplies color
  /** Procedural surface: 0 plain, 1 wood grain, 2 brick speckle, 3 concrete, 4 checker, 5 stripes (shows spin). */
  pattern?: 0 | 1 | 2 | 3 | 4 | 5;
}

export type Motion = 'dynamic' | 'static' | 'kinematic';

export interface BodyDesc {
  /** World position of the centre of mass. */
  pos: Vec3;
  /** World orientation of the principal inertia frame. */
  rot: Quat;
  linVel: Vec3;
  angVel: Vec3;
  motion: Motion;
  /** Mass in kg. Ignored unless dynamic. */
  mass: number;
  /** Principal moments. All zero marks a particle: three degrees of freedom, never rotates. */
  inertia: Vec3;
  gravityScale: number;
}

export interface ColliderDesc {
  body: number;
  shape: Shape;
  /** Pose in the body frame (relative to the centre of mass, in the principal frame). */
  pos: Vec3;
  rot: Quat;
  /** Static and dynamic friction coefficients. Pairs combine by geometric mean. */
  frictionStatic: number;
  frictionDynamic: number;
  /** 16-bit membership and filter. A pair collides if (a.group & b.mask) and (b.group & a.mask). */
  group: number;
  mask: number;
  /** Colliders with the same non-zero family never collide with each other. */
  family: number;
}

export interface VisualDesc {
  body: number;
  shape: VisualShape;
  pos: Vec3;
  rot: Quat;
  material: number;
}

/** Angular behaviour. The joint frame's local X is the hinge / twist axis. */
export type AngularMode =
  | { type: 'free' }
  | { type: 'fixed' }
  /** Rotation about X only, optionally limited (radians) and/or motorised. */
  | { type: 'hinge'; limit?: [number, number]; motor?: MotorDesc }
  /** Swing cone half-angle and twist range, for ragdolls. */
  | { type: 'cone'; swing: number; twist: [number, number] };

export interface MotorDesc {
  /** Target angular speed of B relative to A about the hinge axis, rad/s. */
  speed: number;
  maxTorque: number;
}

export interface JointDesc {
  bodyA: number;
  /** Must differ from bodyA. Either may be static. */
  bodyB: number;
  /** Anchors and frames in each body's local frame. */
  anchorA: Vec3;
  anchorB: Vec3;
  frameA: Quat;
  frameB: Quat;
  /**
   * Linear axes in frame A. true = locked. X may be left free for a slider, with an optional travel limit.
   * Ball joints, hinges and welds lock all three.
   */
  linear: [boolean, boolean, boolean];
  sliderLimit?: [number, number];
  angular: AngularMode;
  /** Infinity = hard constraint (augmented Lagrangian, Eq. 8). Finite = ramped stiffness (Eq. 16). */
  linearStiffness: number;
  angularStiffness: number;
  /** Breaks when the force (N) or torque (N m) magnitude exceeds this. Infinity = unbreakable. */
  breakForce: number;
  breakTorque: number;
  /** Jointed bodies skip collision with each other unless this is true. */
  collide: boolean;
}

export type SpringMode =
  /** Finite stiffness, resists both ways. */
  | 'spring'
  /** Hard, tension only: |d| <= rest. */
  | 'rope'
  /** Hard, both ways: |d| = rest. */
  | 'rod';

export interface SpringDesc {
  bodyA: number;
  bodyB: number;
  anchorA: Vec3;
  anchorB: Vec3;
  rest: number;
  mode: SpringMode;
  /** N/m, used when mode is 'spring'. */
  stiffness: number;
  /** N s/m along the spring direction. */
  damping: number;
  /** Breaks when the force exceeds this (N). */
  breakForce: number;
  /** Render radius; 0 hides it (cloth springs are normally hidden). */
  radius: number;
  material: number;
}

/** Stable Neo-Hookean tetrahedron over four particle bodies. */
export interface TetDesc {
  bodies: [number, number, number, number];
  /** Corners of the shape without stress, for a body that starts out deformed. Default: the initial positions. */
  rest?: [Vec3, Vec3, Vec3, Vec3];
  /** Lame parameters in Pa. */
  mu: number;
  lambda: number;
  damping: number;
}

/**
 * Resistance to bending: a weighted sum of up to four particles that vanishes for every flat shape, held at zero by a spring. (-1, 2, -1) along a
 * thread is its curvature, (1, -1, -1, 1) on a cell its twist.
 */
export interface BendDesc {
  /** Particles. With three of them the last one repeats the first and has weight 0. */
  bodies: [number, number, number, number];
  /** They add up to zero. */
  weights: [number, number, number, number];
  /** N per metre of the sum. */
  stiffness: number;
  /** s. The stiffness times this acts against changes of the sum. */
  damping: number;
  /** Springs it lies on. It ends when one of them breaks. NONE (0xffffffff) for none. */
  springs: [number, number];
}

/**
 * What makes a surface solid between its vertices, too. The vertices have sphere colliders of the same radius, friction and family, which then only touch
 * planes: everything else meets the triangles and their corners.
 */
export interface SolidDesc {
  /** Half the thickness, metres. */
  radius: number;
  friction: number;
  /** Nothing of the same non-zero family is touched, except by `self`. */
  family: number;
  /** The surface touches itself, away from the immediate neighbourhood. Needs `size`. */
  self: boolean;
  /** N/m, that of the threads. A vertex weighs next to nothing, but whoever pushes it pulls at them. Default 0. */
  stiffness?: number;
}

/** A triangle mesh whose vertices are particle bodies: cloth, or the skin of a soft body. */
export interface SurfaceDesc {
  /** Triples of body indices. */
  triangles: Uint32Array;
  /** Per triangle, up to three spring indices; the triangle disappears when any of them breaks. 0xffffffff = none. */
  tearSprings?: Uint32Array;
  material: number;
  doubleSided: boolean;
  /** Optional UV per triangle corner (6 floats per triangle) for patterns. */
  uvs?: Float32Array;
  /** Metres that the UVs 0..1 span on the cloth at rest. */
  size?: [number, number];
  /** Collides as a surface. Without it only the colliders of the vertices do. */
  solid?: SolidDesc;
  /** Air pushes on its triangles: SolverParams.wind and airDensity. */
  air?: boolean;
}

export interface SolverParams {
  /** 'vbd' disables the dual update and uses fixed penalty stiffness, for comparison. */
  method: 'avbd' | 'vbd';
  /** Fixed step for one tick. The paper uses 1/60. */
  dt: number;
  substeps: number;
  iterations: number;
  gravity: Vec3;
  /** Eq. 18. Share of the previous step's constraint error that is ignored, for joints, ropes and rods. */
  alpha: number;
  /** The same for contacts. */
  contactAlpha: number;
  /** Eq. 12. Stiffness ramp rate, in the normalised units described in docs/ARCHITECTURE.md. */
  beta: number;
  /** Eq. 19. Warm-start decay. */
  gamma: number;
  /** Eq. 10. Initial stiffness, relative to effective mass / dt^2. */
  kStart: number;
  /** Upper bound on any penalty stiffness ("Bounding the Dual Variables"). */
  kMax: number;
  /** Penalty used for hard constraints when method is 'vbd', N/m. */
  vbdStiffness: number;
  /** Eq. 14 instead of the unclamped Hessian for bounded forces. */
  stiffnessRescaling: boolean;
  /** Section 6: solve with alpha = 1, then one extra alpha = 0 iteration that does not feed velocity. */
  postStabilize: boolean;
  frictionScale: number;
  linearDamping: number;
  angularDamping: number;
  /** Penetration left in place so that resting contacts persist, metres. */
  contactSlop: number;
  /** m/s. Moves surfaces with `air`, by the area and the direction they turn towards it. */
  wind: Vec3;
  /** kg/m^3 of the air that such surfaces move through. */
  airDensity: number;
}

export interface CameraDesc {
  target: Vec3;
  distance: number;
  /** Radians. yaw 0 looks along -Z; pitch > 0 looks down. */
  yaw: number;
  pitch: number;
  fov?: number;
}

/** One shot of a scene that is worth following with the camera. */
export interface ShotDesc {
  /** The shot begins when this body has moved so far from where it was built, metres. */
  cue: { body: number; moved: number };
  /** Where to look from. With `follow`, the target is measured from that body. */
  camera: CameraDesc;
  follow?: number;
}

/** Runtime handle passed to scripted scenes. Implemented by the app over whichever world is running. */
export interface SceneRuntime {
  /** Both can jump back when the visitor rewinds. A script that keeps notes of its own has to notice. */
  readonly time: number;
  readonly tick: number;
  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void;
  setMotorSpeed(joint: number, speed: number): void;
  /** SolverParams.wind from now on. Surfaces with `air` feel it. */
  setWind(wind: Vec3): void;
  spawn(spec: SpawnSpec): void;
  /** One-off velocity change to everything in a sphere. Calling it every tick with strength = a dt gives a steady wind. */
  field(event: FieldEvent): void;
  /** Where the bodies that the camera follows or waits for were a few ticks ago (SimWorld.watched). Empty until that is known. */
  readonly watched?: ReadonlyMap<number, Vec3>;
  /** -1..1 values from WASD / arrows / on-screen pad. */
  readonly input: { x: number; y: number; action: boolean };
}

export interface SpawnSpec {
  shape: Exclude<Shape, { type: 'plane' }>;
  /** Default: dynamic. */
  motion?: 'dynamic' | 'static';
  pos: Vec3;
  rot?: Quat;
  linVel?: Vec3;
  angVel?: Vec3;
  density?: number;
  friction?: number;
  material?: MaterialDesc;
}

export interface SceneDesc {
  bodies: BodyDesc[];
  colliders: ColliderDesc[];
  visuals: VisualDesc[];
  materials: MaterialDesc[];
  joints: JointDesc[];
  springs: SpringDesc[];
  tets: TetDesc[];
  bends?: BendDesc[];
  surfaces: SurfaceDesc[];
  camera: CameraDesc;
  /** A body the camera travels with, for scenes with a vehicle. */
  follow?: number;
  /** What the camera shows by itself, in the order of the story, until somebody takes it over. Before the first cue it is `camera`. */
  shots?: ShotDesc[];
  /** Overrides on DEFAULT_PARAMS. */
  params: Partial<SolverParams>;
  /** Runs once per tick, before the step. */
  update?: (rt: SceneRuntime) => void;
  /** What `update` keeps from one tick to the next: plain data, which a world that is taken back to an earlier moment takes back too. */
  memory?: object[];
  /** Spare body slots for things the user throws in. Default 2048. */
  spawnHeadroom?: number;
}

export interface SceneOption {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  /** Changing it rebuilds the scene. Use 'log' for body counts. */
  scale?: 'linear' | 'log';
}

/** 'own': what visitors build themselves. */
export type SceneCategory = 'own' | 'paper' | 'structures' | 'machines' | 'soft' | 'scale';

export interface SceneDef {
  id: string;
  title: string;
  category: SceneCategory;
  /** e.g. 'Fig. 6' when it reproduces a result from the paper. */
  figure?: string;
  /** One or two plain sentences on what to look at. */
  caption: string;
  /** What to try with the mouse / keys. */
  hint?: string;
  /** Keys the scene's script reads through SceneRuntime.input: 'w', 'a', 's', 'd' to steer, ' ' for its action. */
  keys?: readonly string[];
  options?: SceneOption[];
  /** Opens with time standing still. */
  still?: boolean;
  build(options: Record<string, number>): SceneDesc;
}
