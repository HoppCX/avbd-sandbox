// The scene contract. A SceneDesc is plain data: every solver (GPU, CPU reference, lab baselines) and the
// renderer consume the same description. Units are SI: metres, kilograms, seconds, newtons, radians. +Y is up.
import type { FieldEvent } from '../sim/types.ts';

export type Vec3 = [number, number, number];
/** x, y, z, w */
export type Quat = [number, number, number, number];

/**
 * Collision primitives. Capsules and cylinders run along local Y; the half length of a capsule is that of its core. A hull is the convex hull of its
 * points, at most 32 and every one of them a corner, with the centre of mass at the origin and the principal axes along x, y, z: make it with
 * placedHull (src/math/hull.ts), and never change it. A plane is y <= 0 in its local frame (normal +Y), static only. */
export type Shape =
  | { type: 'box'; half: Vec3 }
  | { type: 'sphere'; radius: number }
  | { type: 'capsule'; radius: number; halfLength: number }
  | { type: 'cylinder'; radius: number; halfLength: number }
  | { type: 'hull'; points: Vec3[] }
  | { type: 'plane' };

/** Render-only shapes, used when what you see is not what collides (a torus over a ring of capsules). */
export type VisualShape =
  | Shape
  /** Torus in the local XZ plane, axis +Y. */
  | { type: 'torus'; radius: number; tube: number };

export interface MaterialDesc {
  /** Linear-light RGB would be ambiguous here, so colours are sRGB in 0..1. */
  color: Vec3;
  roughness?: number; // default 0.6
  metalness?: number;
  /** Share of the light that passes through a thin surface. */
  sheer?: number; // default 0.42, ordinary cloth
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
  /** A spring that has all of its stiffness from the first step on, like the threads of a cloth: docs/NUMERICS.md, "Cloth". */
  firm?: boolean;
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

/** What one direction of a stick does: a name, and what happens at its -1 (left, down) and +1 (right, up). */
export interface Lever {
  label: string;
  ends: readonly [string, string];
}

/**
 * What a visitor does to a machine, in the words shown beside the controls. Two sticks and a button are all there is: W A S D, the left stick of a
 * gamepad and the left pad on the glass are SceneRuntime.input.x and y; the arrow keys, the right stick and the right pad are input.right; Space, the
 * lowest button of a gamepad and the round button on the glass are input.action. SceneDef.keys says which of them the scene listens to.
 */
export interface Controls {
  left?: { x?: Lever; y?: Lever };
  right?: { x?: Lever; y?: Lever };
  action?: string;
  /** The stick whose y the two triggers of a gamepad move as well. */
  triggers?: 'left' | 'right';
}

/** What a magnet or a claw holds. Lives in SceneBuilder.memory, so that it goes back in time with the world. The runtime fills it in. */
export interface Hold {
  /** The body it holds, or -1. */
  body: number;
  /** The weld between the two, or -1. */
  joint: number;
}

export interface GripSpec {
  /** Middle and direction of the gripping face, in the frame of the holder's body (SceneBuilder.anchorFor). */
  at: Vec3;
  direction: Vec3;
  /** How far from the face it still catches something, metres. */
  reach: number;
  /** The weld gives way above this force, N. */
  strength: number;
}

/** Runtime handle passed to scripted scenes. Implemented by the app over whichever world is running. */
export interface SceneRuntime {
  /** Both can jump back when the visitor rewinds. A script that keeps notes of its own has to notice. */
  readonly time: number;
  readonly tick: number;
  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void;
  setMotorSpeed(joint: number, speed: number): void;
  /** Pays a rope out, or a rod, at so many m/s; negative speeds haul it in. It holds its length at 0. Like a motor, it goes on until told otherwise. */
  setReelSpeed?(spring: number, speed: number): void;
  /** Welds the first dynamic body before the face of `holder` to it, as soon as one is within reach; to be called every tick while the magnet is on. */
  grip?(hold: Hold, holder: number, spec: GripSpec): void;
  /** Lets go of it. */
  release?(hold: Hold): void;
  /** SolverParams.wind from now on. Surfaces with `air` feel it. */
  setWind?(wind: Vec3): void;
  spawn(spec: SpawnSpec): void;
  /** One-off velocity change to everything in a sphere. Calling it every tick with strength = a dt gives a steady wind. */
  field(event: FieldEvent): void;
  /** Where the bodies that the camera follows or waits for were a few ticks ago (SimWorld.watched). Empty until that is known. */
  readonly watched?: ReadonlyMap<number, Vec3>;
  /** -1..1 values from W A S D, the left stick of a gamepad or the pad on the screen; `right` from the arrow keys, the right stick or the second pad. */
  readonly input: { x: number; y: number; action: boolean; right?: { readonly x: number; readonly y: number } };
  /** Present values of the scene's options, for those that are `live`. Without it, they are as the scene was built. */
  readonly options?: Readonly<Record<string, number>>;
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
  /** The camera also turns with that body, and so stays behind a vehicle. */
  followTurns?: boolean;
  /** What the camera shows by itself, in the order of the story, until somebody takes it over. Before the first cue it is `camera`. */
  shots?: ShotDesc[];
  /** Bodies whose positions somebody on the processor wants to know, a few ticks late. With those of the camera at most 32. */
  watch?: number[];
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
  /**
   * For a number of bodies: the scene may open with another value than `value`, one that suits the graphics card (src/app/sizing.ts), between `min`
   * and this. It should still look and load well with that many.
   */
  auto?: number;
  /** The value stands for a word (src/scene/glyphs.ts) and is typed as one. */
  kind?: 'word';
  /** The scene's script follows it through SceneRuntime.options, so changing it does not build the scene anew. */
  live?: boolean;
}

/** 'own': what visitors build themselves. 'exercises': src/exercises. */
export type SceneCategory = 'showpieces' | 'own' | 'exercises' | 'paper' | 'structures' | 'machines' | 'soft' | 'scale';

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
  /** Keys the scene's script reads through SceneRuntime.input: 'w', 'a', 's', 'd' to steer, 'arrowup' and so on for input.right, ' ' for its action. */
  keys?: readonly string[];
  /** Names for what these keys do. Shown while the scene is up. */
  controls?: Controls;
  options?: SceneOption[];
  /** Opens with time standing still. */
  still?: boolean;
  build(options: Record<string, number>): SceneDesc;
  /** The scene comes in a file of its own, and build() works once that is here: src/scene/late.ts. */
  late?: { here(): boolean; fetch(): Promise<void> };
}
