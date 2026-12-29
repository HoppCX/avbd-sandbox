// Scene authoring. Authors work in world space and in each body's own "author frame" (wherever they find it natural to put
// the origin). Dynamic bodies are re-expressed here in the principal inertia frame at the centre of mass, which is what
// SceneDesc requires, and every collider, visual, joint anchor and spring end is converted on the way.

import type {
  AngularMode,
  BendDesc,
  BodyDesc,
  CameraDesc,
  ColliderDesc,
  JointDesc,
  MaterialDesc,
  Motion,
  MotorDesc,
  Quat,
  SceneDesc,
  SceneRuntime,
  Shape,
  ShotDesc,
  SolverParams,
  SpringDesc,
  SpringMode,
  SurfaceDesc,
  TetDesc,
  Vec3,
  VisualDesc,
  VisualShape,
} from './types.ts';
import * as v3 from '../math/vec.ts';
import { FABRICS, type Fabric, type FabricName } from './fabrics.ts';
import { MOST_WIND, PARAM_LIMITS } from '../sim/defaults.ts';
import * as quat from '../math/quat.ts';
import * as mat3 from '../math/mat3.ts';

export type SolidShape = Exclude<Shape, { type: 'plane' }>;

/** Collider surface properties. Given per part, or once for a whole body. */
export interface SurfaceOptions {
  /** kg/m^3, default 1000. A part of density 0 collides but adds no mass. */
  density?: number;
  /** One coefficient for both, or [static, dynamic]. Default 0.6. */
  friction?: number | [number, number];
  material?: number;
  group?: number;
  mask?: number;
  family?: number;
  /** False leaves the collider undrawn, for when separate visuals stand in for it. */
  visible?: boolean;
}

export interface BodyOptions {
  /** World position of the author-frame origin. */
  at: Vec3;
  rot?: Quat;
  motion?: Motion;
  /** Velocity of the author-frame origin, and angular velocity in world axes. */
  vel?: Vec3;
  spin?: Vec3;
  gravityScale?: number;
  /** Overrides the mass computed from densities; the inertia tensor is scaled with it. */
  mass?: number;
}

export interface Part extends SurfaceOptions {
  shape: SolidShape;
  pos?: Vec3;
  rot?: Quat;
}

export type ShapeOptions = BodyOptions & SurfaceOptions;

export interface VisualOptions {
  pos?: Vec3;
  rot?: Quat;
  material?: number;
}

export interface JointOptions {
  /** Infinity (default) is a hard constraint. */
  stiffness?: number;
  angularStiffness?: number;
  breakForce?: number;
  breakTorque?: number;
  /** Jointed bodies ignore each other unless true. Breakable joints need it, or the fragments would pass through. */
  collide?: boolean;
}

export interface SpringOptions {
  stiffness?: number;
  damping?: number;
  /** Defaults to the distance between the two points. */
  rest?: number;
  radius?: number;
  material?: number;
  breakForce?: number;
}

export interface ClothOptions {
  /** Vertex (0, 0), and the step from one vertex to the next along each grid direction. */
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  nx: number;
  ny: number;
  /** What it is made of. Gives everything from here to `tear`, and whatever is said besides wins. Without it mass, radius, stretch and shear are needed. */
  fabric?: FabricName | Fabric;
  /** Total mass of the sheet, shared equally by the vertices. That of a fabric follows the area, so vertices at a hem weigh half. */
  mass?: number;
  /** Collision radius of each vertex. */
  radius?: number;
  /** Whether the threads along u and v are springs of the stiffness `stretch` (default), keep their length ('rod') or only resist tension ('rope'). */
  threads?: SpringMode;
  /** Spring stiffnesses in N/m. Zero omits that family. */
  stretch?: number;
  shear?: number;
  /** Springs from every vertex to the next but one: cheap, but they also resist stretching, and folds sharper than their rest length buckle. */
  bend?: number;
  /**
   * N per metre of x0 - 2 x1 + x2 along each thread, or one value for the threads along u and one for those along v. What a thread stands for is a
   * strip as wide as the threads are apart, so a sheet of flexural rigidity B (N m) has B dv / du^3 along u: clothBending() has it for any grid.
   * The threads at the hems stand for half a strip and get half of it.
   */
  bending?: number | [number, number];
  /** N per metre of x00 - x10 - x01 + x11 of each cell: resistance to twisting, which bends no thread. */
  twist?: number;
  /** s. Times the stiffness it is what acts against the rate of bending and twisting. */
  bendDamping?: number;
  /** N s/m of the springs. */
  damping?: number;
  material: number;
  friction?: number;
  pin?: (i: number, j: number) => boolean;
  /** Moves a vertex off the flat grid before the springs are measured, so that the sheet starts, and tends to stay, folded. */
  drape?: (flat: Vec3, i: number, j: number) => Vec3;
  /** Spring force in N at which the cloth rips. */
  tear?: number;
  /** How many times as strong the threads along the edges and at pinned vertices are, where cloth is sewn double. Default 1. */
  hem?: number;
  /** Colliders in one family ignore each other. Default: a fresh family, so no self-collision. 0 keeps self-collision. */
  family?: number;
  /** Collides between its vertices, too. Then `radius` is half the thickness and can be as small as that of real cloth. */
  solid?: boolean;
  /** Folds do not pass through each other. Only with `solid`. */
  self?: boolean;
  /** Air pushes on it, see SolverParams.wind. */
  air?: boolean;
}

export interface Cloth {
  nx: number;
  ny: number;
  family: number;
  /** Body index of vertex (i, j). */
  at(i: number, j: number): number;
}

/**
 * Bending and twist of a cloth with vertices `du` and `dv` metres apart, for a flexural rigidity in N m (E t^3 / 12 of a thin plate; 1e-6 to 1e-5 for silk
 * and cotton, 1e-4 and more for canvas). The energy is that of a plate whose Poisson ratio is 0,
 *     B/2 (x_uu^2 + x_vv^2 + 2 x_uv^2) du dv,
 * with x_uu = (x0 - 2 x1 + x2) / du^2 and x_uv = (x00 - x10 - x01 + x11) / (du dv). So a finer grid drapes in the same folds.
 */
export function clothBending(rigidity: number, du: number, dv = du): Required<Pick<ClothOptions, 'twist'>> & { bending: [number, number] } {
  return { bending: [(rigidity * dv) / du ** 3, (rigidity * du) / dv ** 3], twist: (2 * rigidity) / (du * dv) };
}

/**
 * Metres that the vertices of a fabric are thicker than it is. Contacts leave a penetration of `contactSlop`, 2 mm, and between two vertices a thread is a chord
 * of what it lies on, so without it a ball would show through the silk on it.
 */
const CUSHION = 0.003;

/** What a fabric means for cloth({ fabric }) whose vertices are `du` and `dv` metres apart. `mass` is that of an inner vertex here. */
function weave(fabric: FabricName | Fabric | undefined, du: number, dv: number): Partial<ClothOptions> {
  if (!fabric) return {};
  const f: Fabric = typeof fabric === 'string' ? FABRICS[fabric] : fabric;
  // A cell sheared by the angle g has one diagonal longer and the other shorter by g du dv / L. Both together hold the energy G/2 g^2 du dv.
  const shear = (f.shear * (du * du + dv * dv)) / (2 * du * dv);
  return {
    mass: f.density * du * dv, radius: f.thickness / 2 + CUSHION, threads: f.threads, stretch: f.stretch, shear, ...clothBending(f.rigidity, du, dv), bendDamping: f.damping,
    damping: f.damping * shear, friction: f.friction, tear: f.tear * Math.min(du, dv),
  };
}

export interface SoftOptions {
  /** Centre of the lattice. */
  center: Vec3;
  rot?: Quat;
  size: Vec3;
  /** Number of cubes along each axis. */
  cells: [number, number, number];
  density: number;
  /** Lame parameters, Pa. */
  mu: number;
  lambda: number;
  damping?: number;
  material: number;
  friction?: number;
  /** Collision radius of the surface vertices. */
  radius: number;
  family?: number;
  /** Collides between its vertices, too. */
  solid?: boolean;
  /** Warps the lattice: takes a point of the cube [-1, 1]^3 to a point of the same cube. */
  warp?: (p: Vec3) => Vec3;
}

export interface SoftBody {
  family: number;
  bodies: number[];
  at(i: number, j: number, k: number): number;
}

export interface ChainOptions {
  radius: number;
  /** Mass of one link. */
  linkMass: number;
  material: number;
  friction?: number;
  /** Bodies the first and last link are pinned to, at the first and last point. */
  from?: number;
  to?: number;
  family?: number;
}

export interface RingOptions {
  at: Vec3;
  rot?: Quat;
  /** Radius of the circle the capsule ends lie on, and radius of the wire. */
  radius: number;
  tube: number;
  segments: number;
  density?: number;
  friction?: number;
  material: number;
  motion?: Motion;
  family?: number;
}

export interface RagdollOptions {
  /** Point between the feet. The doll stands upright facing +Z before `rot` turns it about that point. */
  at: Vec3;
  rot?: Quat;
  scale?: number;
  skin: number;
  shirt: number;
  trousers: number;
  vel?: Vec3;
}

export interface Ragdoll {
  pelvis: number;
  chest: number;
  head: number;
  bodies: number[];
}

interface Frame {
  /** Author-frame origin and orientation in the world. */
  at: Vec3;
  rot: Quat;
  /** Centre of mass in the author frame, and orientation of the principal frame relative to the author frame. */
  com: Vec3;
  principal: Quat;
}

const ORIGIN: Vec3 = [0, 0, 0];
const IDENTITY: Quat = [0, 0, 0, 1];
const DEFAULT_FRICTION = 0.6;
const DEFAULT_DENSITY = 1000;
const NO_TEAR = 0xffffffff;

interface MassProperties {
  mass: number;
  com: Vec3;
  /** About the centre of mass, author axes. */
  tensor: mat3.Mat3;
}

/** Volume and principal moments per unit density of a solid, about its own centre and axes. */
export function solidProperties(shape: SolidShape): { volume: number; moments: Vec3 } {
  switch (shape.type) {
    case 'box': {
      const [a, b, c] = shape.half;
      const volume = 8 * a * b * c;
      return { volume, moments: [(volume / 3) * (b * b + c * c), (volume / 3) * (a * a + c * c), (volume / 3) * (a * a + b * b)] };
    }
    case 'sphere': {
      const volume = (4 / 3) * Math.PI * shape.radius ** 3;
      const i = 0.4 * volume * shape.radius ** 2;
      return { volume, moments: [i, i, i] };
    }
    case 'capsule': {
      // A cylinder of length H plus two hemispheres whose centroids sit 3r/8 beyond its end caps.
      const r = shape.radius;
      const h = 2 * shape.halfLength;
      const cylinder = Math.PI * r * r * h;
      const ends = (4 / 3) * Math.PI * r ** 3;
      const axial = (cylinder * r * r) / 2 + 0.4 * ends * r * r;
      const across = cylinder * ((r * r) / 4 + (h * h) / 12) + ends * (0.4 * r * r + (h * h) / 4 + (3 * h * r) / 8);
      return { volume: cylinder + ends, moments: [across, axial, across] };
    }
  }
}

function massProperties(parts: readonly Part[], density: number): MassProperties {
  const solids = parts.map((p) => {
    const s = solidProperties(p.shape);
    const rho = p.density ?? density;
    return { mass: rho * s.volume, moments: v3.scale(s.moments, rho), pos: p.pos ?? ORIGIN, rot: p.rot };
  });
  let mass = 0;
  let com: Vec3 = [0, 0, 0];
  for (const s of solids) {
    mass += s.mass;
    com = v3.addScaled(com, s.pos, s.mass);
  }
  if (!(mass > 0)) throw new Error('a dynamic body needs positive mass');
  com = v3.scale(com, 1 / mass);
  let tensor = mat3.diagonal([0, 0, 0]);
  for (const s of solids) {
    let own = mat3.diagonal(s.moments);
    if (s.rot) {
      const r = mat3.fromQuat(s.rot);
      own = mat3.mul(mat3.mul(r, own), mat3.transpose(r));
    }
    // Parallel-axis theorem: m (|d|^2 E - d d^T).
    const [x, y, z] = v3.sub(s.pos, com);
    const shift: mat3.Mat3 = [y * y + z * z, -x * y, -x * z, -x * y, x * x + z * z, -y * z, -x * z, -y * z, x * x + y * y];
    tensor = mat3.add(tensor, mat3.add(own, mat3.scale(shift, s.mass)));
  }
  return { mass, com, tensor };
}

/** Principal moments and frame. A tensor that is already diagonal keeps the author's axes. */
function principalAxes(tensor: mat3.Mat3): { moments: Vec3; rotation: Quat } {
  const off = Math.abs(tensor[1]) + Math.abs(tensor[2]) + Math.abs(tensor[5]);
  if (off <= 1e-9 * (tensor[0] + tensor[4] + tensor[8])) return { moments: [tensor[0], tensor[4], tensor[8]], rotation: [0, 0, 0, 1] };
  const e = mat3.eigenSymmetric(tensor);
  return { moments: e.values, rotation: e.rotation };
}

const isIdentity = (q: Quat): boolean => q[0] === 0 && q[1] === 0 && q[2] === 0 && q[3] === 1;

export class SceneBuilder {
  private readonly bodies: BodyDesc[] = [];
  private readonly frames: Frame[] = [];
  private readonly colliders: ColliderDesc[] = [];
  private readonly visuals: VisualDesc[] = [];
  private readonly materials: MaterialDesc[] = [];
  private readonly materialKeys = new Map<string, number>();
  private readonly joints: JointDesc[] = [];
  private readonly springs: SpringDesc[] = [];
  private readonly tets: TetDesc[] = [];
  private readonly bends: BendDesc[] = [];
  private readonly surfaces: SurfaceDesc[] = [];
  private readonly scripts: ((rt: SceneRuntime) => void)[] = [];
  private readonly memories: object[] = [];
  private cameraDesc: CameraDesc = { target: [0, 1, 0], distance: 10, yaw: 0.6, pitch: 0.35 };
  private overrides: Partial<SolverParams> = {};
  private followed: number | undefined;
  private readonly shots: ShotDesc[] = [];
  private headroomSlots: number | undefined;
  private families = 0;
  private worldAnchor = -1;
  private fallbackMaterial = -1;

  // ------------------------------------------------------------------------------------------------------------ settings

  material(desc: MaterialDesc): number {
    const key = JSON.stringify([desc.color, desc.roughness, desc.metalness, desc.emissive, desc.pattern, desc.sheer]);
    let index = this.materialKeys.get(key);
    if (index === undefined) {
      index = this.materials.push(desc) - 1;
      this.materialKeys.set(key, index);
    }
    return index;
  }

  camera(desc: CameraDesc): void {
    this.cameraDesc = desc;
  }

  /** Lets the camera travel with a body. */
  follow(body: number): void {
    this.followed = body;
  }

  /** Adds a shot to what the camera shows by itself. */
  shot(shot: ShotDesc): void {
    this.shots.push(shot);
  }

  params(patch: Partial<SolverParams>): void {
    this.overrides = { ...this.overrides, ...patch };
  }

  /** What a script has to remember between ticks, as plain data. Unlike a variable of its own it goes back when time is turned back. */
  memory<T extends object>(initial: T): T {
    this.memories.push(initial);
    return initial;
  }

  /** Scripts run once per tick in the order they were added. */
  script(run: (rt: SceneRuntime) => void): void {
    this.scripts.push(run);
  }

  headroom(slots: number): void {
    this.headroomSlots = slots;
  }

  /** A collision family not used by anything else. */
  newFamily(): number {
    return ++this.families;
  }

  // -------------------------------------------------------------------------------------------------------------- bodies

  /** A body made of several parts, given in the author frame. */
  compound(parts: readonly Part[], options: ShapeOptions): number {
    const motion = options.motion ?? 'dynamic';
    const at = options.at;
    const rot = options.rot ?? IDENTITY;
    let com: Vec3 = ORIGIN;
    let principal: Quat = IDENTITY;
    let mass = 0;
    let inertia: Vec3 = [0, 0, 0];
    // Static and kinematic bodies keep the author frame: a kinematic body must spin about the origin the author chose.
    if (motion === 'dynamic') {
      const p = massProperties(parts, options.density ?? DEFAULT_DENSITY);
      const axes = principalAxes(p.tensor);
      com = p.com;
      principal = axes.rotation;
      mass = options.mass ?? p.mass;
      inertia = v3.scale(axes.moments, mass / p.mass);
    }
    const lever = v3.length(com) === 0 ? ORIGIN : quat.rotate(rot, com);
    const spin = options.spin ?? ORIGIN;
    const body = this.bodies.push({
      pos: v3.add(at, lever),
      rot: isIdentity(principal) ? [...rot] : quat.normalize(quat.mul(rot, principal)),
      linVel: v3.add(options.vel ?? ORIGIN, v3.cross(spin, lever)),
      angVel: [...spin],
      motion,
      mass,
      inertia,
      gravityScale: options.gravityScale ?? 1,
    }) - 1;
    this.frames.push({ at: [...at], rot: [...rot], com, principal });
    for (const part of parts) this.addCollider(body, part, options);
    return body;
  }

  box(half: Vec3, options: ShapeOptions): number {
    return this.compound([{ shape: { type: 'box', half } }], options);
  }

  sphere(radius: number, options: ShapeOptions): number {
    return this.compound([{ shape: { type: 'sphere', radius } }], options);
  }

  /** Axis along the author Y axis. */
  capsule(radius: number, halfLength: number, options: ShapeOptions): number {
    return this.compound([{ shape: { type: 'capsule', radius, halfLength } }], options);
  }

  /** A point mass with three degrees of freedom and a spherical collider (none when radius is 0). */
  particle(radius: number, mass: number, options: ShapeOptions): number {
    const motion = options.motion ?? 'dynamic';
    const body = this.bodies.push({
      pos: [...options.at],
      rot: [0, 0, 0, 1],
      linVel: [...(options.vel ?? ORIGIN)],
      angVel: [0, 0, 0],
      motion,
      mass: motion === 'dynamic' ? mass : 0,
      inertia: [0, 0, 0],
      gravityScale: options.gravityScale ?? 1,
    }) - 1;
    this.frames.push({ at: [...options.at], rot: IDENTITY, com: ORIGIN, principal: IDENTITY });
    if (radius > 0) this.addCollider(body, { shape: { type: 'sphere', radius } }, options);
    return body;
  }

  /** The ground at y = 0. */
  ground(options: SurfaceOptions = {}): number {
    const body = this.bodies.push({
      pos: [0, 0, 0], rot: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], motion: 'static', mass: 0, inertia: [0, 0, 0], gravityScale: 1,
    }) - 1;
    this.frames.push({ at: [0, 0, 0], rot: IDENTITY, com: ORIGIN, principal: IDENTITY });
    const material = options.material ?? this.material({ color: [0.8, 0.77, 0.71], roughness: 0.92, pattern: 4 });
    this.pushCollider(body, { type: 'plane' }, ORIGIN, IDENTITY, { ...options, material });
    return body;
  }

  /** The static body that world-space joints and springs hang from. It has no collider. */
  anchorBody(): number {
    if (this.worldAnchor < 0) {
      this.worldAnchor = this.compound([], { at: [0, 0, 0], motion: 'static' });
    }
    return this.worldAnchor;
  }

  /** A render-only shape, placed in the body's author frame. */
  visual(body: number, shape: VisualShape, options: VisualOptions = {}): void {
    const local = this.toBodyFrame(body, options.pos ?? ORIGIN, options.rot ?? IDENTITY);
    this.visuals.push({ body, shape, pos: local.pos, rot: local.rot, material: options.material ?? this.defaultMaterial() });
  }

  /** World position of the centre of mass. */
  position(body: number): Vec3 {
    return [...this.desc(body).pos];
  }

  bodyMass(body: number): number {
    return this.desc(body).mass;
  }

  /** World position of an author-frame point of a body. */
  worldPoint(body: number, point: Vec3): Vec3 {
    const f = this.frame(body);
    return v3.add(f.at, quat.rotate(f.rot, point));
  }

  /** A world point expressed in the body's principal frame, as joints and springs store it. */
  anchorFor(body: number, world: Vec3): Vec3 {
    const d = this.desc(body);
    return quat.rotateInv(d.rot, v3.sub(world, d.pos));
  }

  // -------------------------------------------------------------------------------------------------------------- joints

  private joint(
    bodyA: number,
    bodyB: number,
    at: Vec3,
    axis: Vec3,
    linear: [boolean, boolean, boolean],
    angular: AngularMode,
    options: JointOptions,
    sliderLimit?: [number, number],
  ): number {
    const frame = quat.fromTo([1, 0, 0], axis);
    const local = (body: number): Quat => quat.normalize(quat.mul(quat.conj(this.desc(body).rot), frame));
    const desc: JointDesc = {
      bodyA,
      bodyB,
      anchorA: this.anchorFor(bodyA, at),
      anchorB: this.anchorFor(bodyB, at),
      frameA: local(bodyA),
      frameB: local(bodyB),
      linear,
      angular,
      linearStiffness: options.stiffness ?? Infinity,
      angularStiffness: options.angularStiffness ?? Infinity,
      breakForce: options.breakForce ?? Infinity,
      breakTorque: options.breakTorque ?? Infinity,
      collide: options.collide ?? false,
    };
    if (sliderLimit) desc.sliderLimit = sliderLimit;
    return this.joints.push(desc) - 1;
  }

  /** Anchors are a single world point, so the joint starts satisfied. */
  ball(a: number, b: number, at: Vec3, options: JointOptions = {}): number {
    return this.joint(a, b, at, [1, 0, 0], [true, true, true], { type: 'free' }, options);
  }

  /** Angles are of B relative to A about `axis`, zero in the built pose. */
  hinge(a: number, b: number, at: Vec3, axis: Vec3, options: JointOptions & { limit?: [number, number]; motor?: MotorDesc } = {}): number {
    const angular: AngularMode = { type: 'hinge' };
    if (options.limit) angular.limit = options.limit;
    if (options.motor) angular.motor = { ...options.motor };
    return this.joint(a, b, at, axis, [true, true, true], angular, options);
  }

  weld(a: number, b: number, at: Vec3, options: JointOptions = {}): number {
    return this.joint(a, b, at, [1, 0, 0], [true, true, true], { type: 'fixed' }, options);
  }

  /** Translation along `axis` only, orientation held. */
  slider(a: number, b: number, at: Vec3, axis: Vec3, options: JointOptions & { limit?: [number, number] } = {}): number {
    return this.joint(a, b, at, axis, [false, true, true], { type: 'fixed' }, options, options.limit);
  }

  /** Ball joint whose B may swing `swing` radians away from `axis` and twist about it within `twist`. */
  cone(a: number, b: number, at: Vec3, axis: Vec3, options: JointOptions & { swing: number; twist: [number, number] }): number {
    return this.joint(a, b, at, axis, [true, true, true], { type: 'cone', swing: options.swing, twist: options.twist }, options);
  }

  // ------------------------------------------------------------------------------------------------------------- springs

  private link(mode: SpringMode, a: number, pa: Vec3, b: number, pb: Vec3, options: SpringOptions): number {
    const radius = options.radius ?? 0;
    return this.springs.push({
      bodyA: a,
      bodyB: b,
      anchorA: this.anchorFor(a, pa),
      anchorB: this.anchorFor(b, pb),
      rest: options.rest ?? v3.distance(pa, pb),
      mode,
      stiffness: mode === 'spring' ? (options.stiffness ?? 1000) : Infinity,
      damping: options.damping ?? 0,
      breakForce: options.breakForce ?? Infinity,
      radius,
      material: options.material ?? (radius > 0 ? this.defaultMaterial() : 0),
    }) - 1;
  }

  /** Points are in world space. */
  spring(a: number, pa: Vec3, b: number, pb: Vec3, options: SpringOptions): number {
    return this.link('spring', a, pa, b, pb, options);
  }

  /** Tension only: the ends can approach freely but never separate beyond the rest length. */
  rope(a: number, pa: Vec3, b: number, pb: Vec3, options: SpringOptions = {}): number {
    return this.link('rope', a, pa, b, pb, options);
  }

  /** Holds the ends at exactly the rest length. */
  rod(a: number, pa: Vec3, b: number, pb: Vec3, options: SpringOptions = {}): number {
    return this.link('rod', a, pa, b, pb, options);
  }

  // ---------------------------------------------------------------------------------------------------------- assemblies

  /** A sheet of particles joined by structural and shear springs and bend elements, with a renderable surface. */
  cloth(options: ClothOptions): Cloth {
    const { nx, ny } = options;
    const family = options.family ?? this.newFamily();
    const ids = new Int32Array(nx * ny);
    const at = (i: number, j: number): number => ids[j * nx + i]!;
    const points = Array.from({ length: nx * ny }, (_, c): Vec3 => {
      const i = c % nx, j = Math.floor(c / nx);
      const flat = v3.addScaled(v3.addScaled(options.origin, options.u, i), options.v, j);
      return options.drape ? options.drape(flat, i, j) : flat;
    });
    /** Mean distance between neighbours. `drape` may have changed that of the grid. */
    const pace = (from: number, step: number): number => {
      let sum = 0;
      for (let c = 0; c < nx * ny; c++) if (step === nx ? c >= nx : c % nx > 0) sum += v3.distance(points[c]!, points[c - step]!);
      return sum / from;
    };
    const du = pace((nx - 1) * ny, 1), dv = pace(nx * (ny - 1), nx);
    const o = { ...weave(options.fabric, du, dv), ...options };
    const { mass: total, radius, stretch, shear } = o;
    if (total === undefined || radius === undefined || stretch === undefined || shear === undefined) throw new Error('cloth needs a fabric, or a mass, radius, stretch and shear');
    const share = (k: number, n: number): number => (k === 0 || k === n - 1 ? 0.5 : 1);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const mass = options.mass === undefined ? total * share(i, nx) * share(j, ny) : total / (nx * ny);
        ids[j * nx + i] = this.particle(radius, mass, {
          at: points[j * nx + i]!,
          motion: o.pin?.(i, j) ? 'static' : 'dynamic',
          family,
          visible: false,
          friction: o.friction ?? DEFAULT_FRICTION,
        });
      }
    }
    const extras: SpringOptions = { damping: o.damping ?? 0 }, strength = o.tear ?? Infinity;
    const tie = (i0: number, j0: number, i1: number, j1: number, stiffness: number, mode?: SpringMode): number => {
      if (stiffness <= 0 || i1 < 0 || i1 >= nx || j1 >= ny) return NO_TEAR;
      const a = at(i0, j0);
      const b = at(i1, j1);
      // A spring between two pinned vertices can never do anything.
      if (this.desc(a).motion !== 'dynamic' && this.desc(b).motion !== 'dynamic') return NO_TEAR;
      const along = (k0: number, k1: number, n: number): boolean => k0 === k1 && (k0 === 0 || k0 === n - 1);
      const sewn = along(i0, i1, nx) || along(j0, j1, ny) || this.desc(a).motion !== 'dynamic' || this.desc(b).motion !== 'dynamic';
      return this.link(mode ?? 'spring', a, this.position(a), b, this.position(b), { ...extras, stiffness, breakForce: strength * (sewn ? (o.hem ?? 1) : 1) });
    };
    const right = new Uint32Array(nx * ny).fill(NO_TEAR);
    const up = right.slice();
    const diagonal = right.slice();
    /** The other diagonal of each cell. */
    const across = right.slice();
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const c = j * nx + i;
        right[c] = tie(i, j, i + 1, j, stretch, o.threads);
        up[c] = tie(i, j, i, j + 1, stretch, o.threads);
        diagonal[c] = tie(i, j, i + 1, j + 1, shear);
        if (i > 0) across[c - 1] = tie(i, j, i - 1, j + 1, shear);
        tie(i, j, i + 2, j, o.bend ?? 0);
        tie(i, j, i, j + 2, o.bend ?? 0);
      }
    }
    const [alongU, alongV] = typeof o.bending === 'object' ? o.bending : [o.bending ?? 0, o.bending ?? 0];
    const resist = (stiffness: number, bodies: BendDesc['bodies'], weights: BendDesc['weights'], springs: BendDesc['springs']): void => {
      if (stiffness > 0 && bodies.some((b) => this.desc(b).motion === 'dynamic')) this.bends.push({ bodies, weights, stiffness, damping: o.bendDamping ?? 0, springs });
    };
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const c = j * nx + i, atHemU = j === 0 || j === ny - 1 ? 0.5 : 1, atHemV = i === 0 || i === nx - 1 ? 0.5 : 1;
        if (i > 0 && i < nx - 1) resist(alongU * atHemU, [at(i - 1, j), at(i, j), at(i + 1, j), at(i - 1, j)], [-1, 2, -1, 0], [right[c - 1]!, right[c]!]);
        if (j > 0 && j < ny - 1) resist(alongV * atHemV, [at(i, j - 1), at(i, j), at(i, j + 1), at(i, j - 1)], [-1, 2, -1, 0], [up[c - nx]!, up[c]!]);
        // Whichever way a rip runs through a cell, it crosses one of the diagonals.
        if (i < nx - 1 && j < ny - 1) resist(o.twist ?? 0, [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)], [1, -1, -1, 1], [diagonal[c]!, across[c]!]);
      }
    }
    const quads = (nx - 1) * (ny - 1);
    const triangles = new Uint32Array(quads * 6);
    const uvs = new Float32Array(quads * 12);
    const tearSprings = new Uint32Array(quads * 6);
    let t = 0;
    const corner = (i: number, j: number): void => {
      triangles[t] = at(i, j);
      uvs[2 * t] = i / (nx - 1);
      uvs[2 * t + 1] = j / (ny - 1);
      t++;
    };
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const c = j * nx + i;
        tearSprings.set([right[c]!, up[c + 1]!, diagonal[c]!, diagonal[c]!, right[c + nx]!, up[c]!], t);
        corner(i, j); corner(i + 1, j); corner(i + 1, j + 1);
        corner(i, j); corner(i + 1, j + 1); corner(i, j + 1);
      }
    }
    // Given for unbreakable cloth too: the knife cuts springs of any strength.
    const surface: SurfaceDesc = {
      triangles, tearSprings, uvs, material: o.material, doubleSided: true, size: [(nx - 1) * du, (ny - 1) * dv],
    };
    if (o.solid) surface.solid = { radius, friction: o.friction ?? DEFAULT_FRICTION, family, self: o.self ?? false, stiffness: stretch };
    if (o.air) surface.air = true;
    this.surfaces.push(surface);
    return { nx, ny, family, at };
  }

  /**
   * A lattice of stable Neo-Hookean tetrahedra, six per cube (the Kuhn split, so neighbouring cubes share face diagonals
   * without any alternation), skinned with its outer faces.
   */
  softBox(o: SoftOptions): SoftBody {
    const [cx, cy, cz] = o.cells;
    const family = o.family ?? this.newFamily();
    const rot = o.rot ?? IDENTITY;
    const nodes = (cx + 1) * (cy + 1) * (cz + 1);
    const index = (i: number, j: number, k: number): number => i + (cx + 1) * (j + (cy + 1) * k);
    const positions: Vec3[] = [];
    for (let k = 0; k <= cz; k++) {
      for (let j = 0; j <= cy; j++) {
        for (let i = 0; i <= cx; i++) {
          const unit: Vec3 = [(2 * i) / cx - 1, (2 * j) / cy - 1, (2 * k) / cz - 1];
          const p = v3.scale(v3.mul(o.warp ? o.warp(unit) : unit, o.size), 0.5);
          positions.push(v3.add(o.center, quat.rotate(rot, p)));
        }
      }
    }
    // Kuhn split: walk from corner 000 to 111 along the three axes in every order. Odd orders are mirrored.
    const orders: [number, number, number, boolean][] = [
      [0, 1, 2, false], [1, 2, 0, false], [2, 0, 1, false], [0, 2, 1, true], [2, 1, 0, true], [1, 0, 2, true],
    ];
    const local: [number, number, number, number][] = [];
    const volumes = new Float64Array(nodes);
    for (let k = 0; k < cz; k++) {
      for (let j = 0; j < cy; j++) {
        for (let i = 0; i < cx; i++) {
          for (const [a, b, c, odd] of orders) {
            const step = [i, j, k];
            const node = (): number => index(step[0]!, step[1]!, step[2]!);
            const n0 = node();
            step[a]!++;
            const n1 = node();
            step[b]!++;
            const n2 = node();
            step[c]!++;
            const n3 = node();
            const tet: [number, number, number, number] = odd ? [n0, n1, n3, n2] : [n0, n1, n2, n3];
            const [p0, p1, p2, p3] = tet.map((n) => positions[n]!) as [Vec3, Vec3, Vec3, Vec3];
            const volume = v3.dot(v3.sub(p1, p0), v3.cross(v3.sub(p2, p0), v3.sub(p3, p0))) / 6;
            if (!(volume > 1e-9)) throw new Error('soft body has a flat or inverted tetrahedron');
            for (const n of tet) volumes[n]! += volume / 4;
            local.push(tet);
          }
        }
      }
    }
    const bodies: number[] = [];
    for (let k = 0; k <= cz; k++) {
      for (let j = 0; j <= cy; j++) {
        for (let i = 0; i <= cx; i++) {
          const n = index(i, j, k);
          const outer = i === 0 || j === 0 || k === 0 || i === cx || j === cy || k === cz;
          bodies.push(this.particle(outer ? o.radius : 0, o.density * volumes[n]!, {
            at: positions[n]!, family, visible: false, friction: o.friction ?? DEFAULT_FRICTION,
          }));
        }
      }
    }
    const at = (i: number, j: number, k: number): number => bodies[index(i, j, k)]!;
    for (const tet of local) {
      this.tets.push({ bodies: tet.map((n) => bodies[n]!) as TetDesc['bodies'], mu: o.mu, lambda: o.lambda, damping: o.damping ?? 0 });
    }
    const skin = this.latticeSkin(o.cells, at, o.material);
    if (o.solid) skin.solid = { radius: o.radius, friction: o.friction ?? DEFAULT_FRICTION, family, self: false, stiffness: 0 };
    this.surfaces.push(skin);
    return { family, bodies, at };
  }

  /** A ball-like soft body: the cube lattice pushed most of the way out to a sphere. */
  softBlob(o: Omit<SoftOptions, 'size' | 'warp' | 'cells'> & { sphere: number; cells: number }): SoftBody {
    const d = 2 * o.sphere;
    // Fully round would flatten the tetrahedra at the cube's corners, so keep a fifth of the cube.
    const warp = (p: Vec3): Vec3 => {
      const length = v3.length(p);
      if (length === 0) return p;
      const cube = Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
      return v3.scale(p, 0.2 + (0.8 * cube) / length);
    };
    return this.softBox({ ...o, size: [d, d, d], cells: [o.cells, o.cells, o.cells], warp });
  }

  /** The six outer faces of a lattice, wound counter-clockwise from outside and split along the Kuhn diagonals. */
  private latticeSkin(cells: [number, number, number], at: (i: number, j: number, k: number) => number, material: number): SurfaceDesc {
    const tris: number[] = [];
    const uvs: number[] = [];
    for (let axis = 0; axis < 3; axis++) {
      // (p, q, axis) is a cyclic permutation, so p x q points along +axis.
      const p = (axis + 1) % 3;
      const q = (axis + 2) % 3;
      for (const far of [false, true]) {
        for (let u = 0; u < cells[p]!; u++) {
          for (let w = 0; w < cells[q]!; w++) {
            const corner = (du: number, dw: number): [number, number, number] => {
              const c = [0, 0, 0];
              c[axis] = far ? cells[axis]! : 0;
              c[p] = u + du;
              c[q] = w + dw;
              return [at(c[0]!, c[1]!, c[2]!), (u + du) / cells[p]!, (w + dw) / cells[q]!];
            };
            const a = corner(0, 0);
            const b = corner(1, 0);
            const c = corner(1, 1);
            const d = corner(0, 1);
            const faces = far ? [a, b, c, a, c, d] : [a, c, b, a, d, c];
            for (const [body, s, t] of faces) {
              tris.push(body);
              uvs.push(s, t);
            }
          }
        }
      }
    }
    return { triangles: Uint32Array.from(tris), uvs: Float32Array.from(uvs), material, doubleSided: false };
  }

  /** Capsule links along a polyline, one per segment, joined by ball sockets at the shared points. */
  chain(points: readonly Vec3[], o: ChainOptions): number[] {
    const links: number[] = [];
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i]!;
      const b = points[i + 1]!;
      const length = v3.distance(a, b);
      const link = this.capsule(o.radius, length / 2, {
        at: v3.lerp(a, b, 0.5),
        rot: quat.fromTo([0, 1, 0], v3.sub(b, a)),
        mass: o.linkMass,
        material: o.material,
        friction: o.friction ?? DEFAULT_FRICTION,
        family: o.family ?? 0,
      });
      const previous = i === 0 ? o.from : links[i - 1];
      if (previous !== undefined) this.ball(previous, link, a);
      links.push(link);
    }
    if (o.to !== undefined) this.ball(links[links.length - 1]!, o.to, points[points.length - 1]!);
    return links;
  }

  /** A torus made of capsule segments, in the author XZ plane (axis +Y), drawn as a torus. */
  ring(o: RingOptions): number {
    const parts: Part[] = [];
    const n = o.segments;
    const chord = 2 * o.radius * Math.sin(Math.PI / n);
    const mid = o.radius * Math.cos(Math.PI / n);
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * (i + 0.5)) / n;
      parts.push({
        shape: { type: 'capsule', radius: o.tube, halfLength: chord / 2 },
        pos: [mid * Math.cos(a), 0, mid * Math.sin(a)],
        // Capsule axis (local Y) onto the tangent (-sin a, 0, cos a).
        rot: quat.fromTo([0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]),
        visible: false,
      });
    }
    const body = this.compound(parts, {
      at: o.at,
      rot: o.rot ?? IDENTITY,
      density: o.density ?? 7800,
      friction: o.friction ?? 0.4,
      motion: o.motion ?? 'dynamic',
      family: o.family ?? 0,
    });
    this.visual(body, { type: 'torus', radius: (o.radius + mid) / 2, tube: o.tube }, { material: o.material });
    return body;
  }

  /** An articulated figure of eleven bodies with anatomical joint limits, about 1.75 m tall at scale 1. */
  ragdoll(o: RagdollOptions): Ragdoll {
    const s = o.scale ?? 1;
    const rot = o.rot ?? IDENTITY;
    const world = (p: Vec3): Vec3 => v3.add(o.at, quat.rotate(rot, v3.scale(p, s)));
    const dir = (d: Vec3): Vec3 => quat.rotate(rot, d);
    const bodies: number[] = [];
    const base = { vel: o.vel ?? ORIGIN, friction: 0.7 };
    const block = (center: Vec3, half: Vec3, material: number): number => {
      const b = this.box(v3.scale(half, s), { ...base, at: world(center), rot, material });
      bodies.push(b);
      return b;
    };
    const limb = (from: Vec3, to: Vec3, radius: number, material: number): number => {
      const a = world(from);
      const b = world(to);
      // Shortened a little so that the two segments of a limb do not start inside each other's caps.
      const half = v3.distance(a, b) / 2 - radius * s * 1.05;
      const id = this.capsule(radius * s, Math.max(half, 0.01), {
        ...base, at: v3.lerp(a, b, 0.5), rot: quat.fromTo([0, 1, 0], v3.sub(b, a)), material,
      });
      bodies.push(id);
      return id;
    };
    const pelvis = block([0, 0.99, 0], [0.15, 0.085, 0.09], o.trousers);
    const chest = block([0, 1.3, 0], [0.18, 0.2, 0.1], o.shirt);
    const head = this.sphere(0.125 * s, { ...base, at: world([0, 1.66, 0]), rot, material: o.skin });
    bodies.push(head);
    this.cone(pelvis, chest, world([0, 1.085, 0]), dir([0, 1, 0]), { swing: 0.45, twist: [-0.4, 0.4] });
    this.cone(chest, head, world([0, 1.52, 0]), dir([0, 1, 0]), { swing: 0.6, twist: [-0.8, 0.8] });
    for (const side of [-1, 1]) {
      const shoulder: Vec3 = [side * 0.25, 1.43, 0];
      const elbow: Vec3 = [side * 0.29, 1.14, 0];
      const wrist: Vec3 = [side * 0.31, 0.83, 0];
      const upper = limb(shoulder, elbow, 0.05, o.shirt);
      const fore = limb(elbow, wrist, 0.043, o.skin);
      this.cone(chest, upper, world(shoulder), dir(v3.normalize(v3.sub(elbow, shoulder))), { swing: 1.7, twist: [-1.2, 1.2] });
      // Positive angles about +X move a hanging segment backwards, so elbows bend negative and knees positive.
      this.hinge(upper, fore, world(elbow), dir([1, 0, 0]), { limit: [-2.3, 0] });
      const hip: Vec3 = [side * 0.095, 0.9, 0];
      const knee: Vec3 = [side * 0.1, 0.48, 0];
      const ankle: Vec3 = [side * 0.1, 0.02, 0];
      const thigh = limb(hip, knee, 0.07, o.trousers);
      const shin = limb(knee, ankle, 0.056, o.trousers);
      this.cone(pelvis, thigh, world(hip), dir([0, -1, 0]), { swing: 1.0, twist: [-0.5, 0.5] });
      this.hinge(thigh, shin, world(knee), dir([1, 0, 0]), { limit: [0, 2.3] });
    }
    return { pelvis, chest, head, bodies };
  }

  // --------------------------------------------------------------------------------------------------------------- build

  build(): SceneDesc {
    const scripts = [...this.scripts];
    const scene: SceneDesc = {
      bodies: this.bodies,
      colliders: this.colliders,
      visuals: this.visuals,
      materials: this.materials,
      joints: this.joints,
      springs: this.springs,
      tets: this.tets,
      surfaces: this.surfaces,
      camera: this.cameraDesc,
      params: this.overrides,
    };
    if (this.bends.length > 0) scene.bends = this.bends;
    if (scripts.length > 0) scene.update = (rt) => scripts.forEach((run) => run(rt));
    if (this.memories.length > 0) scene.memory = [...this.memories];
    if (this.followed !== undefined) scene.follow = this.followed;
    if (this.shots.length > 0) scene.shots = this.shots;
    if (this.headroomSlots !== undefined) scene.spawnHeadroom = this.headroomSlots;
    validateScene(scene);
    return scene;
  }

  // ------------------------------------------------------------------------------------------------------------ internal

  private desc(body: number): BodyDesc {
    const d = this.bodies[body];
    if (!d) throw new Error(`no body ${body}`);
    return d;
  }

  private frame(body: number): Frame {
    const f = this.frames[body];
    if (!f) throw new Error(`no body ${body}`);
    return f;
  }

  private defaultMaterial(): number {
    if (this.fallbackMaterial < 0) this.fallbackMaterial = this.material({ color: [0.87, 0.84, 0.77] });
    return this.fallbackMaterial;
  }

  private toBodyFrame(body: number, pos: Vec3, rot: Quat): { pos: Vec3; rot: Quat } {
    const f = this.frame(body);
    const p = v3.sub(pos, f.com);
    if (isIdentity(f.principal)) return { pos: p, rot: [...rot] };
    const inverse = quat.conj(f.principal);
    return { pos: quat.rotate(inverse, p), rot: quat.normalize(quat.mul(inverse, rot)) };
  }

  private pushCollider(body: number, shape: Shape, pos: Vec3, rot: Quat, o: SurfaceOptions): void {
    const friction = o.friction ?? DEFAULT_FRICTION;
    const [frictionStatic, frictionDynamic] = typeof friction === 'number' ? [friction, friction] : friction;
    const local = this.toBodyFrame(body, pos, rot);
    this.colliders.push({
      body, shape, pos: local.pos, rot: local.rot, frictionStatic, frictionDynamic,
      group: o.group ?? 1, mask: o.mask ?? 0xffff, family: o.family ?? 0,
    });
    if (o.visible !== false) {
      this.visuals.push({ body, shape, pos: [...local.pos], rot: [...local.rot], material: o.material ?? this.defaultMaterial() });
    }
  }

  private addCollider(body: number, part: Part, defaults: SurfaceOptions): void {
    this.pushCollider(body, part.shape, part.pos ?? ORIGIN, part.rot ?? IDENTITY, { ...defaults, ...part });
  }
}

// -------------------------------------------------------------------------------------------------------------- validation

function fail(message: string): never {
  throw new Error(`invalid scene: ${message}`);
}

const finite = (values: readonly number[], what: string): void => {
  for (const x of values) if (!Number.isFinite(x)) fail(`${what} is not finite`);
};

const unit = (q: Quat, what: string): void => {
  finite(q, what);
  if (Math.abs(Math.hypot(...q) - 1) > 1e-6) fail(`${what} is not a unit quaternion`);
};

const positive = (x: number, what: string): void => {
  if (!(x > 0)) fail(`${what} must be positive`);
};

const index = (i: number, count: number, what: string): void => {
  if (!Number.isInteger(i) || i < 0 || i >= count) fail(`${what} index ${i} is out of range`);
};

function validShape(shape: VisualShape, what: string): void {
  const sizes = shape.type === 'box' ? shape.half
    : shape.type === 'sphere' ? [shape.radius]
    : shape.type === 'capsule' || shape.type === 'cylinder' ? [shape.radius, shape.halfLength]
    : shape.type === 'torus' ? [shape.radius, shape.tube]
    : [];
  finite(sizes, `${what} size`);
  for (const s of sizes) positive(s, `${what} size`);
}

/** Throws with a readable message on the first inconsistency. The builder runs it on every build. */
export function validateScene(scene: SceneDesc): void {
  const n = scene.bodies.length;
  scene.bodies.forEach((b, i) => {
    const what = `body ${i}`;
    finite(b.pos, `${what} position`);
    finite(b.linVel, `${what} velocity`);
    finite(b.angVel, `${what} angular velocity`);
    finite(b.inertia, `${what} inertia`);
    finite([b.mass, b.gravityScale], `${what} mass or gravity scale`);
    unit(b.rot, `${what} rotation`);
    if (b.motion === 'dynamic') {
      positive(b.mass, `${what} mass`);
      const particle = b.inertia.every((x) => x === 0);
      if (!particle && !b.inertia.every((x) => x > 0)) fail(`${what} inertia must be all positive or all zero`);
    }
  });
  const particle = (i: number): boolean => scene.bodies[i]!.motion === 'dynamic' && scene.bodies[i]!.inertia.every((x) => x === 0);
  const dynamic = (i: number): boolean => scene.bodies[i]!.motion === 'dynamic';
  scene.colliders.forEach((c, i) => {
    const what = `collider ${i}`;
    index(c.body, n, `${what} body`);
    finite(c.pos, `${what} position`);
    unit(c.rot, `${what} rotation`);
    validShape(c.shape, what);
    finite([c.frictionStatic, c.frictionDynamic], `${what} friction`);
    if (c.frictionStatic < 0 || c.frictionDynamic < 0) fail(`${what} friction is negative`);
    for (const bits of [c.group, c.mask]) if (!Number.isInteger(bits) || bits < 0 || bits > 0xffff) fail(`${what} group or mask is not 16-bit`);
    if (!Number.isInteger(c.family) || c.family < 0) fail(`${what} family must be a non-negative integer`);
    if (c.shape.type === 'plane' && scene.bodies[c.body]!.motion !== 'static') fail(`${what}: planes must be static`);
  });
  scene.visuals.forEach((s, i) => {
    index(s.body, n, `visual ${i} body`);
    index(s.material, scene.materials.length, `visual ${i} material`);
    finite(s.pos, `visual ${i} position`);
    unit(s.rot, `visual ${i} rotation`);
    validShape(s.shape, `visual ${i}`);
  });
  scene.materials.forEach((m, i) => {
    finite(m.color, `material ${i} colour`);
    if (m.color.some((x) => x < 0 || x > 1)) fail(`material ${i} colour is outside 0..1`);
  });
  scene.joints.forEach((j, i) => {
    const what = `joint ${i}`;
    index(j.bodyA, n, what);
    index(j.bodyB, n, what);
    if (j.bodyA === j.bodyB) fail(`${what} joins a body to itself`);
    if (!dynamic(j.bodyA) && !dynamic(j.bodyB)) fail(`${what} joins two bodies that cannot move`);
    finite(j.anchorA, `${what} anchor A`);
    finite(j.anchorB, `${what} anchor B`);
    unit(j.frameA, `${what} frame A`);
    unit(j.frameB, `${what} frame B`);
    positive(j.linearStiffness, `${what} linear stiffness`);
    positive(j.angularStiffness, `${what} angular stiffness`);
    positive(j.breakForce, `${what} break force`);
    positive(j.breakTorque, `${what} break torque`);
    if (j.angular.type !== 'free' && (particle(j.bodyA) || particle(j.bodyB))) fail(`${what}: particles have no orientation to constrain`);
    if (j.angular.type === 'hinge') {
      if (j.angular.limit && !(j.angular.limit[0] <= j.angular.limit[1])) fail(`${what} hinge limit is reversed`);
      if (j.angular.motor) {
        finite([j.angular.motor.speed], `${what} motor speed`);
        positive(j.angular.motor.maxTorque, `${what} motor torque`);
      }
    }
    if (j.angular.type === 'cone' && !(j.angular.swing >= 0 && j.angular.twist[0] <= j.angular.twist[1])) fail(`${what} cone limits are invalid`);
    if (j.sliderLimit && !(j.sliderLimit[0] <= j.sliderLimit[1])) fail(`${what} slider limit is reversed`);
  });
  scene.springs.forEach((s, i) => {
    const what = `spring ${i}`;
    index(s.bodyA, n, what);
    index(s.bodyB, n, what);
    if (s.bodyA === s.bodyB) fail(`${what} joins a body to itself`);
    if (!dynamic(s.bodyA) && !dynamic(s.bodyB)) fail(`${what} joins two bodies that cannot move`);
    finite(s.anchorA, `${what} anchor A`);
    finite(s.anchorB, `${what} anchor B`);
    finite([s.rest, s.damping, s.radius], `${what} rest, damping or radius`);
    if (s.rest < 0 || s.damping < 0 || s.radius < 0) fail(`${what} rest, damping and radius must not be negative`);
    if (s.mode === 'spring') {
      finite([s.stiffness], `${what} stiffness`);
      positive(s.stiffness, `${what} stiffness`);
    }
    positive(s.breakForce, `${what} break force`);
    if (s.radius > 0) index(s.material, scene.materials.length, `${what} material`);
  });
  scene.tets.forEach((t, i) => {
    for (const b of t.bodies) {
      index(b, n, `tet ${i}`);
      if (!particle(b) && dynamic(b)) fail(`tet ${i} uses a body that is not a particle`);
    }
    if (new Set(t.bodies).size !== 4) fail(`tet ${i} repeats a vertex`);
    positive(t.mu, `tet ${i} mu`);
    positive(t.lambda, `tet ${i} lambda`);
    finite([t.mu, t.lambda, t.damping], `tet ${i} parameters`);
  });
  (scene.bends ?? []).forEach((b, i) => {
    const what = `bend ${i}`, members = b.bodies.filter((_, c) => b.weights[c] !== 0);
    for (const body of b.bodies) {
      index(body, n, what);
      if (!particle(body) && dynamic(body)) fail(`${what} uses a body that is not a particle`);
    }
    if (new Set(members).size !== members.length) fail(`${what} repeats a vertex`);
    finite([...b.weights, b.stiffness, b.damping], `${what} parameters`);
    if (Math.abs(b.weights.reduce((sum, w) => sum + w, 0)) > 1e-6 * Math.hypot(...b.weights)) fail(`${what} has weights that do not add up to zero`);
    positive(b.stiffness, `${what} stiffness`);
    if (b.damping < 0) fail(`${what} damping is negative`);
    for (const k of b.springs) if (k !== NO_TEAR) index(k, scene.springs.length, `${what} spring`);
  });
  scene.surfaces.forEach((s, i) => {
    const what = `surface ${i}`;
    if (s.triangles.length % 3 !== 0) fail(`${what} triangle list is not a multiple of three`);
    for (const b of s.triangles) index(b, n, what);
    index(s.material, scene.materials.length, `${what} material`);
    if (s.uvs && s.uvs.length !== 2 * s.triangles.length) fail(`${what} needs one UV per triangle corner`);
    if (s.tearSprings) {
      if (s.tearSprings.length !== s.triangles.length) fail(`${what} needs three tear springs per triangle`);
      for (const k of s.tearSprings) if (k !== NO_TEAR) index(k, scene.springs.length, `${what} tear spring`);
    }
    if (s.size) for (const x of s.size) { finite([x], `${what} size`); positive(x, `${what} size`); }
    if (s.solid) {
      finite([s.solid.radius, s.solid.friction], `${what} radius or friction`);
      positive(s.solid.radius, `${what} radius`);
      if (!((s.solid.stiffness ?? 0) >= 0 && (s.solid.stiffness ?? 0) <= 1e9)) fail(`${what} stiffness is out of range`);
      if (s.solid.friction < 0) fail(`${what} friction is negative`);
      if (!Number.isInteger(s.solid.family) || s.solid.family < 0) fail(`${what} family must be a non-negative integer`);
      if (s.solid.self && !(s.size && s.uvs)) fail(`${what} needs size and UVs to tell where it may touch itself`);
    }
    if ((s.air || s.solid) && s.triangles.some((b) => dynamic(b) && !particle(b))) fail(`${what} is not made of particles`);
  });
  const { wind, airDensity } = scene.params, [thinnest, thickest] = PARAM_LIMITS.airDensity;
  if (wind && !wind.every((v) => Math.abs(v) <= MOST_WIND)) fail(`the wind is stronger than ${MOST_WIND} m/s along an axis`);
  if (airDensity !== undefined && !(airDensity >= thinnest && airDensity <= thickest)) fail('the density of the air is out of range');
  for (const c of [scene.camera, ...(scene.shots ?? []).map((s) => s.camera)]) {
    finite([...c.target, c.distance, c.yaw, c.pitch, c.fov ?? 1], 'camera');
    positive(c.distance, 'camera distance');
  }
  for (const s of scene.shots ?? []) for (const body of [s.cue.body, s.follow ?? s.cue.body]) index(body, n, 'shot');
}
