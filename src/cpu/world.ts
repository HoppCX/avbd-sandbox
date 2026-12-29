import type { AngularMode, BendDesc, JointDesc, Quat, SceneDesc, SolverParams, SpringDesc, TetDesc, Vec3 } from '../scene/types.ts';
import { determinant, fromColumns, inverse } from '../math/mat3.ts';
import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';
import { length, sub } from '../math/vec.ts';
import { carriedMass, loadPath } from '../sim/carried-mass.ts';
import { DEFAULT_PARAMS, NUMERICS } from '../sim/defaults.ts';
import { Air } from './air.ts';
import { Bodies, DYNAMIC, KINEMATIC, PARTICLE } from './bodies.ts';
import { C0, CONTACT_STRIDE, ContactSystem, ERR, KN, KT, LAMBDA, RA, RB, STICK, type Manifold } from './contacts.ts';
import { gyroscopicStep } from './gyro.ts';
import { changeTurn, leftJacobian, realArray, solveLdlt, type Precision, type RealArray } from './linalg.ts';

/**
 * Seven rows per joint: 0..2 linear, 3..5 angular, 6 the hinge motor. The linear rows lie along the axes of A's frame, except in a joint
 * that locks all three: its error pA - pB needs no frame, so row 0 follows the load and none of them turns with a body.
 */
const JOINT_ROWS = 7;
const MOTOR_ROW = 6;
/** Bounds the Jacobian of the swing rows where the axes of a cone joint are nearly opposite. */
const MAX_STRETCH = 5;

class JointState {
  readonly desc: JointDesc;
  readonly a: number;
  readonly b: number;
  readonly angular: AngularMode;
  /** |anchorA| + |anchorB|, the arms on which the joint acts, counted only on bodies that can turn. */
  readonly armLength: number;
  /** All three linear rows are hard: they use `basis` instead of the axes of A's frame. */
  readonly locked: boolean;
  /** World directions of the linear rows of a locked joint, fixed during a step. The first one is that of the load. */
  readonly basis: RealArray;
  broken = false;
  /** The latest dual update asked for more than the strength of the joint: it breaks at the end of the step. */
  overloaded = false;
  /** S for linear and angular rows: effective mass / h^2 and effective inertia / h^2. */
  massScale = 0;
  angScale = 0;
  /** Mass that hangs on the joint, and running means of the force and torque it carries. */
  mass = 0;
  meanForce = 0;
  meanTorque = 0;
  /** Length of the linear error at x^t, m. */
  apart = 0;
  motorSpeed = 0;
  /** Hinge angle at x^t. */
  phi0 = 0;
  /** Subtracted from the geometric value of a row: the active end of a limit, or the motor's travel in this step. */
  readonly offset: RealArray;
  /** Bounds of the multiplier. Limits set one of them to zero at the start of each step. */
  readonly lo: RealArray;
  readonly hi: RealArray;
  readonly c0: RealArray;
  readonly lambda: RealArray;
  readonly k: RealArray;
  /** C* at the latest dual update. */
  readonly err: RealArray;

  constructor(desc: JointDesc, bodies: Bodies, precision: Precision) {
    this.desc = desc;
    this.a = desc.bodyA;
    this.b = desc.bodyB;
    this.angular = desc.angular;
    const arm = (body: number, anchor: Vec3): number => (bodies.meanInertia[body] > 0 ? length(anchor) : 0);
    this.armLength = arm(desc.bodyA, desc.anchorA) + arm(desc.bodyB, desc.anchorB);
    this.locked = desc.linear.every(Boolean) && desc.linearStiffness === Infinity;
    this.basis = realArray(precision, 9);
    loadBasis(1, 0, 0, this.basis);
    if (desc.angular.type === 'hinge' && desc.angular.motor) this.motorSpeed = desc.angular.motor.speed;
    this.offset = realArray(precision, JOINT_ROWS);
    this.lo = realArray(precision, JOINT_ROWS);
    this.hi = realArray(precision, JOINT_ROWS);
    this.c0 = realArray(precision, JOINT_ROWS);
    this.lambda = realArray(precision, JOINT_ROWS);
    this.k = realArray(precision, JOINT_ROWS);
    this.err = realArray(precision, JOINT_ROWS);
  }
}

interface SpringState {
  readonly desc: SpringDesc;
  /** Present rest length, and the speed at which a winch changes it, m/s. */
  rest: number;
  reel: number;
  readonly a: number;
  readonly b: number;
  broken: boolean;
  massScale: number;
  /** Of a rope or rod, as for joints. */
  mass: number;
  meanForce: number;
  lambda: number;
  k: number;
  c0: number;
  err: number;
  overloaded: boolean;
}

interface TetState {
  readonly desc: TetDesc;
  readonly v: readonly [number, number, number, number];
  /** Rest-shape gradients, one triple per vertex: F = sum x_i g_i^T. */
  readonly g: RealArray;
  readonly volume: number;
  scale: number;
  k: number;
  /** det F at the latest dual update. */
  det: number;
}

interface Grab {
  body: number;
  local: Vec3;
  target: Vec3;
  stiffness: number;
  damping: number;
  maxForce: number;
}

export interface CpuWorldOptions {
  /** 'f32' stores every state variable and every accumulated sum in single precision, as the GPU does. */
  precision?: Precision;
  /** Order of body visits in a primal sweep: by index, or grouped by greedy colours to imitate the GPU. */
  order?: 'index' | 'color';
  /**
   * N/m. Counts kStart and beta of the links (joints, ropes, rods, springs) in one unit for the whole scene, as Eq. 12 and 19 of the paper are
   * written: a link knows neither its masses nor its load. For experiments with the parameters. By default every row has a unit of its own, see
   * docs/NUMERICS.md.
   */
  stiffnessUnit?: number;
}

export interface RowInfo {
  kind: 'contact' | 'joint' | 'spring' | 'tet';
  /** Manifold, joint, spring or tet index. */
  index: number;
  /** Contact: 3 * contact + (0 normal, 1 and 2 tangential). Joint: 0..2 linear, 3..5 angular, 6 motor. Otherwise 0. */
  row: number;
  bodyA: number;
  bodyB: number;
  /** Unregularised constraint value C* at the end of the latest step (metres, radians, or strain for tets). */
  error: number;
  lambda: number;
  k: number;
}

const ADJ_JOINT = 0;
const ADJ_SPRING = 1;
const ADJ_TET = 2;
const ADJ_BEND = 3;
const TAG = 4;

/** Mask of a colour, empty for -1 (no colour yet). */
const colorBit = (c: number): number => (c < 0 ? 0 : 1 << c);

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Mass a link holds: the one that hangs on it, unless the mean force it carries says that it must be more or less. */
const heldMass = (mass: number, meanForce: number): number =>
  Math.max(meanForce / NUMERICS.heldAccelerationMax, Math.min(mass, meanForce / NUMERICS.heldAccelerationMin));

/** Well-mixed 32-bit hash of a body index: the colouring priority. */
function hash(i: number): number {
  let h = Math.imul(i ^ (i >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Reference implementation of Augmented Vertex Block Descent (Algorithm 1) for rigid bodies and particles, sequential and
 * in double precision. See docs/ARCHITECTURE.md for the formulation and docs/NUMERICS.md for the choice of units.
 */
export class CpuWorld {
  readonly scene: SceneDesc;
  readonly params: SolverParams;
  readonly bodies: Bodies;
  readonly contacts: ContactSystem;
  time = 0;
  tick = 0;

  private readonly precision: Precision;
  private readonly colored: boolean;
  private readonly stiffnessUnit: number | null;
  private joints: JointState[];
  private readonly springs: SpringState[];
  private readonly tets: TetState[];
  private readonly bends: readonly BendDesc[];
  private readonly air: Air | null;
  /** Bodies the solver moves, in visiting order. */
  private readonly order: Int32Array;
  private readonly priority: Int32Array;
  private readonly color: Int32Array;
  private colorTotal = 1;

  // CSR adjacency: joints, springs, tets and bends change only with weld(); contacts are rebuilt every substep.
  private fixedStart!: Int32Array;
  private fixedItems!: Int32Array;
  private readonly touchStart: Int32Array;
  private touchItems = new Int32Array(64);

  /** Inertial target y (Eq. 2). */
  private readonly yx: RealArray;
  private readonly yr: RealArray;
  /**
   * x - x^t, refreshed whenever a body moves. The turn is the rotation vector r with q = exp(r) q^t: the unknown of the solve, of which q is a
   * consequence. See docs/ARCHITECTURE.md, "Rotations".
   */
  private readonly dx: RealArray;
  private readonly dr: RealArray;

  private readonly H: RealArray;
  private readonly f: RealArray;
  /** The step (dx, dw) that would take the body being solved to its inertial target. */
  private readonly toTarget = new Float64Array(6);
  /** Turn of the body in the world per change of dr. */
  private readonly turnJacobian = new Float64Array(9);
  private readonly spin = new Float64Array(3);
  private readonly diff = new Float64Array(3);

  // Output of evalJoint: value, direction for A (B gets the negative) and angular Jacobians.
  private readonly rowOn = new Uint8Array(JOINT_ROWS);
  private readonly rowC: RealArray;
  // Output of jointForces: Eq. 18, k C + lambda, and that within the bounds of Eq. 13.
  private readonly rowErr = new Float64Array(JOINT_ROWS);
  private readonly rowRaw = new Float64Array(JOINT_ROWS);
  private readonly rowForce = new Float64Array(JOINT_ROWS);
  /** Load of the joint relative to its strength, linear and angular, but at least 1: what the forces have been divided by. */
  private overLin = 1;
  private overAng = 1;
  private readonly rowLin = new Float64Array(3 * JOINT_ROWS);
  private readonly rowAngA = new Float64Array(3 * JOINT_ROWS);
  private readonly rowAngB = new Float64Array(3 * JOINT_ROWS);
  private readonly armA = new Float64Array(3);
  private readonly armB = new Float64Array(3);
  private jointAngle = 0;
  // Output of evalSwing.
  private readonly swing = { forceY: 0, forceZ: 0, dirY: 0, dirZ: 0, share: 0, held: false, error: 0, tiltY: 0, tiltZ: 0 };
  // Output of evalSpring.
  private readonly springN = new Float64Array(3);
  private springLength = 0;
  // Output of springForce.
  private readonly pull = { C: 0, raw: 0, force: 0, k: 0, over: 1 };
  // Output of evalContact and evalTet.
  private readonly contactC = new Float64Array(3);
  private readonly tetF = new Float64Array(9);
  private readonly tetCof = new Float64Array(9);
  /** Change of F since x^t. */
  private readonly tetRate = new Float64Array(9);

  private grabbed: Grab | null = null;
  private h = 1 / 60;
  /** alpha in effect for links and for contacts: the parameters, or 1 and 0 for the two solves of post-stabilisation. */
  private alpha = 0;
  private contactAlpha = 0;

  constructor(scene: SceneDesc, params: Partial<SolverParams> = {}, options: CpuWorldOptions = {}) {
    this.scene = scene;
    this.params = { ...DEFAULT_PARAMS, ...scene.params, ...params };
    const precision = options.precision ?? 'f64';
    this.precision = precision;
    this.colored = options.order === 'color';
    this.stiffnessUnit = options.stiffnessUnit ?? null;
    this.bodies = new Bodies(scene, precision);
    this.contacts = new ContactSystem(scene, this.bodies, precision, true, (spring) => this.springs[spring].broken);
    const n = this.bodies.count;
    this.yx = realArray(precision, 3 * n);
    this.yr = realArray(precision, 3 * n);
    this.dx = realArray(precision, 3 * n);
    this.dr = realArray(precision, 3 * n);
    this.H = realArray(precision, 36);
    this.f = realArray(precision, 6);
    this.rowC = realArray(precision, JOINT_ROWS);

    this.joints = scene.joints.map((j) => {
      if (j.bodyA === j.bodyB) throw new Error('a joint needs two different bodies');
      return new JointState(j, this.bodies, precision);
    });
    this.springs = scene.springs.map((desc) => ({
      desc, rest: desc.rest, reel: 0, a: desc.bodyA, b: desc.bodyB, broken: false, massScale: 0, mass: 0, meanForce: 0, lambda: 0, k: 0, c0: 0, err: 0, overloaded: false,
    }));
    this.tets = [];
    for (const t of scene.tets) {
      const state = makeTet(t, scene, precision);
      if (state) this.tets.push(state);
    }

    this.bends = scene.bends ?? [];
    this.air = Air.of(scene, this.bodies, this.springs);

    this.weigh();

    const solved: number[] = [];
    for (let i = 0; i < n; i++) if (this.bodies.flags[i] & DYNAMIC) solved.push(i);
    this.order = Int32Array.from(solved);
    this.priority = Int32Array.from(solved.sort((p, q) => hash(p) - hash(q)));
    this.color = new Int32Array(n).fill(-1);

    this.touchStart = new Int32Array(n + 1);
    this.connect();
  }

  /** Lists the links of every body. */
  private connect(): void {
    const n = this.bodies.count;
    this.fixedStart = new Int32Array(n + 1);
    const link = (visit: (body: number, item: number) => void): void => {
      this.joints.forEach((j, i) => {
        visit(j.a, i * TAG + ADJ_JOINT);
        visit(j.b, i * TAG + ADJ_JOINT);
      });
      this.springs.forEach((s, i) => {
        visit(s.a, i * TAG + ADJ_SPRING);
        visit(s.b, i * TAG + ADJ_SPRING);
      });
      this.tets.forEach((t, i) => t.v.forEach((v) => visit(v, i * TAG + ADJ_TET)));
      this.bends.forEach((b, i) => b.bodies.forEach((v, c) => { if (b.weights[c] !== 0) visit(v, i * TAG + ADJ_BEND); }));
    };
    link((body) => this.fixedStart[body + 1]++);
    for (let i = 0; i < n; i++) this.fixedStart[i + 1] += this.fixedStart[i];
    this.fixedItems = new Int32Array(this.fixedStart[n]);
    const cursor = this.fixedStart.slice();
    link((body, item) => (this.fixedItems[cursor[body]++] = item));
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Public controls

  setParams(patch: Partial<SolverParams>): void {
    Object.assign(this.params, patch);
  }

  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void {
    this.bodies.v.set(linVel, 3 * body);
    if (angVel) this.bodies.w.set(angVel, 3 * body);
  }

  setMotorSpeed(joint: number, speed: number): void {
    this.joints[joint].motorSpeed = speed;
  }

  /** Lengthens a rope or a rod at this speed, m/s. */
  setReelSpeed(spring: number, speed: number): void {
    this.springs[spring].reel = speed;
  }

  /** Fastens two bodies to each other as they are now. Returns the joint, which isJointBroken() and unweld() know. */
  weld(a: number, b: number, at: Vec3, breakForce = Infinity): number {
    const { x, q } = this.bodies;
    const local = (body: number): { anchor: Vec3; frame: Quat } => {
      const turn = [...q.subarray(4 * body, 4 * body + 4)] as Quat, pos = [...x.subarray(3 * body, 3 * body + 3)] as Vec3;
      return { anchor: quat.rotateInv(turn, v3.sub(at, pos)), frame: quat.conj(turn) };
    };
    const A = local(a), B = local(b);
    this.joints.push(new JointState({
      bodyA: a, bodyB: b, anchorA: A.anchor, anchorB: B.anchor, frameA: A.frame, frameB: B.frame, linear: [true, true, true], angular: { type: 'fixed' },
      linearStiffness: Infinity, angularStiffness: Infinity, breakForce, breakTorque: Infinity, collide: true,
    }, this.bodies, this.precision));
    this.weigh();
    this.connect();
    return this.joints.length - 1;
  }

  unweld(joint: number): void {
    const j = this.joints[joint];
    j.broken = true;
    j.lambda.fill(0);
    j.err.fill(0);
    this.weigh();
  }

  /**
   * Pulls the body-local point towards a world target with a damped spring of about 5 Hz. The force is limited to
   * `maxAcceleration` times the body's mass, so dragging something heavy against an obstacle stays gentle.
   */
  grab(body: number, local: Vec3, target: Vec3, maxAcceleration = 400): void {
    const m = this.bodies.mass[body];
    if (m === 0) return;
    const omega = 2 * Math.PI * 5;
    this.grabbed = {
      body, local: [...local], target: [...target], stiffness: m * omega * omega, damping: 2 * m * omega, maxForce: m * maxAcceleration,
    };
  }

  moveGrab(target: Vec3): void {
    if (this.grabbed) this.grabbed.target = [...target];
  }

  releaseGrab(): void {
    this.grabbed = null;
  }

  isJointBroken(joint: number): boolean {
    return this.joints[joint].broken;
  }

  isSpringBroken(spring: number): boolean {
    return this.springs[spring].broken;
  }

  /** Colours used by the latest substep; 1 with index order. */
  get colorCount(): number {
    return this.colorTotal;
  }

  /** Advances one tick of params.dt. */
  step(): void {
    const { dt, substeps } = this.params;
    this.air?.carry(this.params.wind, dt);
    for (let s = 0; s < substeps; s++) this.substep(dt / substeps);
    this.time += dt;
    this.tick++;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Algorithm 1

  private substep(h: number): void {
    const p = this.params;
    this.h = h;
    this.air?.blow(p, h, this.tick * p.dt);
    this.contacts.update(h, Math.hypot(...p.gravity), p.contactSlop, p.frictionScale);
    this.buildTouchList();
    if (this.colored) this.colorBodies();

    this.alpha = p.postStabilize ? 1 : p.alpha;
    // Not quite 0: bodies that start inside each other are never to be thrown apart, see gentleAlpha.
    this.contactAlpha = p.postStabilize ? 1 : Math.max(p.contactAlpha, 1e-6);
    this.bodies.xt.set(this.bodies.x);
    this.bodies.qt.set(this.bodies.q);
    this.beginConstraints();
    this.beginBodies();
    for (let n = 0; n < p.iterations; n++) {
      this.sweep();
      this.dual(p.method === 'avbd', n === p.iterations - 1);
    }
    this.finishVelocities();
    if (p.postStabilize) {
      // Section 6: remove the remaining error by moving the bodies only. The velocity is already final.
      this.alpha = this.contactAlpha = 0;
      this.sweep();
      this.dual(false, true);
    }
    this.breakOverloaded();
  }

  private buildTouchList(): void {
    const { manifolds, count } = this.contacts;
    const start = this.touchStart;
    const n = this.bodies.count;
    start.fill(0);
    let total = 0;
    for (let i = 0; i < count; i++) {
      const m = manifolds[i];
      start[m.bodyA + 1]++;
      if (m.triangle < 0) start[m.bodyB + 1]++;
      else for (const v of m.corners) start[v + 1]++;
      total += m.triangle < 0 ? 2 : 4;
    }
    for (let i = 0; i < n; i++) start[i + 1] += start[i];
    if (this.touchItems.length < total) this.touchItems = new Int32Array(2 * total);
    // Filling backwards from the end of each range turns the offsets into start offsets again.
    for (let i = count - 1; i >= 0; i--) {
      const m = manifolds[i];
      this.touchItems[--start[m.bodyA + 1]] = i;
      if (m.triangle < 0) this.touchItems[--start[m.bodyB + 1]] = i;
      else for (const v of m.corners) this.touchItems[--start[v + 1]] = i;
    }
    for (let i = 0; i < n; i++) start[i] = start[i + 1];
    start[n] = total;
  }

  /** Greedy colouring by hashed priority: the fixed point of the parallel scheme described in docs/ARCHITECTURE.md. */
  private colorBodies(): void {
    const { color, priority, order, touchStart, touchItems, fixedStart, fixedItems } = this;
    const { manifolds } = this.contacts;
    color.fill(-1);
    let most = 0;
    for (const i of priority) {
      let used = 0;
      for (let k = touchStart[i]; k < touchStart[i + 1]; k++) {
        const m = manifolds[touchItems[k]];
        if (m.triangle < 0) used |= colorBit(color[m.bodyA === i ? m.bodyB : m.bodyA]);
        else {
          if (m.bodyA !== i) used |= colorBit(color[m.bodyA]);
          for (const v of m.corners) if (v !== i) used |= colorBit(color[v]);
        }
      }
      for (let k = fixedStart[i]; k < fixedStart[i + 1]; k++) {
        const index = Math.floor(fixedItems[k] / TAG);
        const tag = fixedItems[k] % TAG;
        if (tag === ADJ_TET) for (const v of this.tets[index].v) used |= colorBit(color[v]);
        else if (tag === ADJ_BEND) {
          if (this.isWhole(this.bends[index])) for (const v of this.bends[index].bodies) used |= colorBit(color[v]);
        } else {
          const link = tag === ADJ_JOINT ? this.joints[index] : this.springs[index];
          if (!link.broken) used |= colorBit(color[link.a === i ? link.b : link.a]);
        }
      }
      color[i] = 31 - Math.clz32(~used & -~used);
      most = Math.max(most, color[i]);
    }
    this.colorTotal = most + 1;
    let at = 0;
    for (let c = 0; c <= most; c++) for (const i of priority) if (color[i] === c) order[at++] = i;
  }

  /** Inertial target, adaptive initial guess (VBD, Eq. 17) and kinematic motion. Algorithm 1, lines 3 and 4. */
  private beginBodies(): void {
    const { bodies, yx, yr, dr, h, spin } = this;
    const { x, xt, v, w, vPrev, inertia, flags, gravityScale } = bodies;
    const [gx, gy, gz] = this.params.gravity;
    const g2 = gx * gx + gy * gy + gz * gz;
    for (let i = 0; i < bodies.count; i++) {
      const o = 3 * i;
      if (flags[i] & DYNAMIC) {
        const s = gravityScale[i];
        yx[o] = xt[o] + h * v[o] + h * h * s * gx;
        yx[o + 1] = xt[o + 1] + h * v[o + 1] + h * h * s * gy;
        yx[o + 2] = xt[o + 2] + h * v[o + 2] + h * h * s * gz;
        // Assume that gravity is cancelled by contacts to the same degree as in the last step. The smoothstep has zero
        // slope at both ends, so a body at rest is not kicked by the noise in its own acceleration.
        let share = 0;
        if (g2 > 0 && s !== 0) {
          const along = ((v[o] - vPrev[o]) * gx + (v[o + 1] - vPrev[o + 1]) * gy + (v[o + 2] - vPrev[o + 2]) * gz) / (h * g2 * s);
          const t = clamp(along, 0, 1);
          share = s * t * t * (3 - 2 * t);
        }
        x[o] = xt[o] + h * v[o] + h * h * share * gx;
        x[o + 1] = xt[o + 1] + h * v[o + 1] + h * h * share * gy;
        x[o + 2] = xt[o + 2] + h * v[o + 2] + h * h * share * gz;
        if (!(flags[i] & PARTICLE)) {
          this.toBody(i, w[o], w[o + 1], w[o + 2]);
          gyroscopicStep(inertia[o], inertia[o + 1], inertia[o + 2], h, spin);
          this.toWorld(i, spin[0], spin[1], spin[2]);
          const kept = Math.min(1, NUMERICS.freeTurnMax / Math.max(h * Math.hypot(spin[0], spin[1], spin[2]), 1e-20));
          for (let k = 0; k < 3; k++) yr[o + k] = dr[o + k] = spin[k] * h * kept;
        }
      } else if (flags[i] & KINEMATIC) {
        x[o] = xt[o] + h * v[o];
        x[o + 1] = xt[o + 1] + h * v[o + 1];
        x[o + 2] = xt[o + 2] + h * v[o + 2];
        for (let k = 0; k < 3; k++) dr[o + k] = w[o + k] * h;
      }
      this.refresh(i);
    }
  }

  /**
   * Warm-started stiffness of a hard row (Eq. 19). `unit` is the natural stiffness of the row: S plus a share for what it has
   * to hold. The result stays within [kStart, cap] units. See docs/NUMERICS.md.
   */
  private warmHard(k: number, unit: number, limit: number): number {
    const p = this.params;
    if (p.method === 'vbd') return p.vbdStiffness;
    return Math.min(p.kMax, Math.max(p.kStart * unit, Math.min(p.gamma * k, limit)));
  }

  /** The same for a row of a joint, rope or rod. */
  private warmLink(k: number, unit: number): number {
    return this.stiffnessUnit === null ? this.warmHard(k, unit, NUMERICS.jointWarmCap * unit) : this.warmHard(k, this.stiffnessUnit, Infinity);
  }

  /** The same for a spring or a tetrahedron, which starts from S and never exceeds its real stiffness (Sec. 3.4). */
  private warmSoft(k: number, scale: number, target: number): number {
    const p = this.params;
    if (p.method === 'vbd') return target;
    return Math.min(target, Math.max(p.kStart * scale, p.gamma * k));
  }

  /** Finds the mass that hangs on every link, at the start and whenever links break. */
  private weigh(): void {
    const { joints, springs } = this;
    const gone = { joint: (i: number) => joints[i].broken, spring: (i: number) => springs[i].broken };
    const path = loadPath(joints.map((j) => j.desc), springs.map((s) => s.desc), gone);
    const mass = carriedMass(this.bodies.invMass, path);
    [...joints, ...springs].forEach((link, i) => {
      // The mean force follows slowly. A link that has more to hold from now on expects that load at once.
      if (mass[i] > link.mass) link.meanForce = Math.max(link.meanForce, NUMERICS.refAcceleration * mass[i]);
      link.mass = mass[i];
    });
  }

  /**
   * Turns row 0 of a locked joint to the force it carried in the last step. Both that force and the stiffness, a tensor, stay what they
   * are in the world: each row takes over the old stiffness along its new direction.
   */
  private followLoad(j: JointState): void {
    const { basis: e, lambda: l, k } = j;
    const fx = l[0] * e[0] + l[1] * e[3] + l[2] * e[6];
    const fy = l[0] * e[1] + l[1] * e[4] + l[2] * e[7];
    const fz = l[0] * e[2] + l[1] * e[5] + l[2] * e[8];
    const size = Math.sqrt(fx * fx + fy * fy + fz * fz);
    if (!(size > 0)) return;
    const nx = fx / size;
    const ny = fy / size;
    const nz = fz / size;
    // The two rows across the load share one stiffness, so K = across I + (along - across) e0 e0^T.
    const turn = (nx * e[0] + ny * e[1] + nz * e[2]) ** 2;
    const along = k[1] + (k[0] - k[1]) * turn;
    k[1] = k[2] = (k[0] + 2 * k[1] - along) / 2;
    k[0] = along;
    loadBasis(nx, ny, nz, e);
    l[0] = size;
    l[1] = l[2] = 0;
  }

  /** Warm start (Eq. 19) and C*(x^t) for every constraint. Runs while the bodies are still at x^t. */
  private beginConstraints(): void {
    const { params: p, bodies, h } = this;
    const fade = this.alpha * p.gamma;
    const contactFade = this.contactAlpha * p.gamma;
    const { invMass, meanInertia } = bodies;
    // Stiffness per load at which that load gives an error of refAcceleration * h^2.
    const perLoad = 1 / (NUMERICS.refAcceleration * h * h);
    const perContactLoad = 1 / (NUMERICS.contactRefAcceleration * h * h);
    const settle = Math.min(1, h / NUMERICS.loadTime);

    for (let i = 0; i < this.contacts.count; i++) {
      const m = this.contacts.manifolds[i];
      const { c } = m;
      for (let k = 0; k < m.count; k++) {
        const o = k * CONTACT_STRIDE;
        const unit = m.massScale + c[o + LAMBDA] * perContactLoad;
        c[o + LAMBDA] *= contactFade;
        c[o + LAMBDA + 1] *= contactFade;
        c[o + LAMBDA + 2] *= contactFade;
        c[o + KN] = this.warmHard(c[o + KN], unit, NUMERICS.contactWarmCap * unit);
        c[o + KT] = this.warmHard(c[o + KT], unit, NUMERICS.contactWarmCap * unit);
      }
    }

    for (const j of this.joints) {
      if (j.broken) continue;
      j.massScale = 1 / ((invMass[j.a] + invMass[j.b]) * h * h);
      const invInertia = (meanInertia[j.a] > 0 ? 1 / meanInertia[j.a] : 0) + (meanInertia[j.b] > 0 ? 1 / meanInertia[j.b] : 0);
      j.angScale = invInertia > 0 ? 1 / (invInertia * h * h) : 0;
      j.offset.fill(0);
      if (j.locked && this.stiffnessUnit === null) this.followLoad(j);
      this.evalJoint(j);
      j.phi0 = this.jointAngle;
      this.jointBounds(j);
      if (j.angular.type === 'cone') {
        // Only the violated part of the tilt is regularised.
        const tilt = Math.hypot(this.rowC[4], this.rowC[5]);
        const over = tilt > j.angular.swing ? 1 - j.angular.swing / tilt : 0;
        this.rowC[4] *= over;
        this.rowC[5] *= over;
      }
      let apart = 0;
      for (let r = 0; r < 3; r++) {
        const c0 = this.rowC[r] - j.offset[r];
        if (this.rowOn[r] && !(j.lo[r] === 0 && c0 < 0) && !(j.hi[r] === 0 && c0 > 0)) apart += c0 * c0;
      }
      j.apart = Math.sqrt(apart);
      const l = j.lambda;
      const force = Math.sqrt(l[0] * l[0] + l[1] * l[1] + l[2] * l[2]);
      const hard = j.desc.linearStiffness === Infinity;
      if (hard) j.meanForce += (force - j.meanForce) * settle;
      j.meanTorque += (Math.sqrt(l[3] * l[3] + l[4] * l[4] + l[5] * l[5]) - j.meanTorque) * settle;
      const held = (hard ? heldMass(j.mass, j.meanForce) : j.mass) / (h * h);
      // Tension adds a geometric stiffness |lambda| r, which a linear row meets as |lambda| / r.
      const turning = j.armLength > 1e-3 ? force / j.armLength : 0;
      // Radius that turns a torque into a comparable force.
      const gyration = Math.sqrt(j.angScale / j.massScale);
      const bending = j.angScale + (held * j.armLength * j.armLength) / 4 + j.meanTorque * perLoad * gyration;
      for (let r = 0; r < JOINT_ROWS; r++) {
        j.c0[r] = this.rowC[r] - j.offset[r];
        const stiffness = rowStiffness(j, r);
        if (stiffness === Infinity) {
          let unit = bending;
          if (r === MOTOR_ROW) unit = j.angScale + Math.abs(l[r]) * perLoad * gyration;
          else if (r < 3) {
            const least = NUMERICS.acrossShare * held;
            if (!j.locked) unit = j.massScale + turning + clamp(Math.abs(l[r]) * perLoad, least, held);
            else unit = r === 0 ? j.massScale + held : j.massScale + turning + least;
          }
          j.k[r] = this.warmLink(j.k[r], unit);
          l[r] = clamp(l[r] * fade, j.lo[r], j.hi[r]);
        } else {
          // At its real stiffness from the start, unlike springs: a hinge in a long pole feels the whole lever arm, for which
          // angScale is far too small. A ramp from there never outruns the decay, and the pole falls over.
          j.k[r] = stiffness;
        }
      }
    }

    for (const s of this.springs) {
      if (s.broken) continue;
      s.massScale = 1 / ((invMass[s.a] + invMass[s.b]) * h * h);
      // The error so far, before a winch moves on: what it pulls in from now on has to come at once, like the turn of a motor.
      s.c0 = this.evalSpring(s);
      s.rest = Math.max(0, s.rest + s.reel * h);
      if (s.desc.firm) s.k = s.desc.stiffness;
      else if (s.desc.mode === 'spring') s.k = this.warmSoft(s.k, this.stiffnessUnit ?? s.massScale, s.desc.stiffness);
      else {
        s.meanForce += (Math.abs(s.lambda) - s.meanForce) * settle;
        const unit = s.massScale + heldMass(s.mass, s.meanForce) / (h * h);
        s.k = this.warmLink(s.k, unit);
        s.lambda *= fade;
      }
    }

    for (const t of this.tets) {
      let sum = 0;
      for (let i = 0; i < 4; i++) sum += invMass[t.v[i]] * (t.g[3 * i] ** 2 + t.g[3 * i + 1] ** 2 + t.g[3 * i + 2] ** 2);
      t.scale = 1 / (h * h * t.volume * sum);
      t.k = this.warmSoft(t.k, t.scale, t.desc.lambda);
    }
  }

  /**
   * Sets the multiplier bounds of a joint and picks the active side of every limit from the values at x^t. A limit row
   * measures the distance beyond the nearer end of its range, so one multiplier serves both ends.
   */
  private jointBounds(j: JointState): void {
    const { rowC } = this;
    j.lo.fill(-NUMERICS.lambdaMax);
    j.hi.fill(NUMERICS.lambdaMax);
    const slider = j.desc.sliderLimit;
    // Travel is the position of B along A's x axis, the negative of the row value.
    if (!j.desc.linear[0] && slider) pickSide(j, 0, rowC[0], -slider[1], -slider[0]);
    const mode = j.angular;
    if (mode.type === 'hinge') {
      if (mode.limit) pickSide(j, 3, rowC[3], mode.limit[0], mode.limit[1]);
      if (mode.motor) {
        j.lo[MOTOR_ROW] = -mode.motor.maxTorque;
        j.hi[MOTOR_ROW] = mode.motor.maxTorque;
        j.offset[MOTOR_ROW] = j.motorSpeed * this.h;
      }
    } else if (mode.type === 'cone') {
      pickSide(j, 3, rowC[3], mode.twist[0], mode.twist[1]);
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Primal step

  private sweep(): void {
    for (const i of this.order) this.solveBody(i);
  }

  /**
   * One block: assemble Eq. 5 and 6 for body i and solve Eq. 4. Links are functions of the pose, so their rows come first, in terms of a small
   * turn of the body where it is now. They are then expressed through the rotation vector dr, in which inertia is quadratic and contacts are linear.
   */
  private solveBody(i: number): void {
    const { bodies, f, H, h, yx, yr, dr, toTarget } = this;
    const { x, qt, mass, inertia, flags } = bodies;
    const o = 3 * i;
    const rigid = !(flags[i] & PARTICLE);
    H.fill(0);
    f.fill(0);
    toTarget[0] = yx[o] - x[o];
    toTarget[1] = yx[o + 1] - x[o + 1];
    toTarget[2] = yx[o + 2] - x[o + 2];
    const d0 = rigid ? yr[o] - dr[o] : 0;
    const d1 = rigid ? yr[o + 1] - dr[o + 1] : 0;
    const d2 = rigid ? yr[o + 2] - dr[o + 2] : 0;

    const linked = this.fixedStart[i + 1] > this.fixedStart[i] || this.grabbed?.body === i;
    if (linked) {
      const J = this.turnJacobian;
      if (rigid) leftJacobian(dr[o], dr[o + 1], dr[o + 2], J);
      for (let k = 0; k < 3; k++) toTarget[3 + k] = J[3 * k] * d0 + J[3 * k + 1] * d1 + J[3 * k + 2] * d2;
      for (let k = this.fixedStart[i]; k < this.fixedStart[i + 1]; k++) {
        const item = this.fixedItems[k];
        const index = Math.floor(item / TAG);
        const tag = item % TAG;
        if (tag === ADJ_JOINT) this.addJoint(this.joints[index], i, rigid);
        else if (tag === ADJ_SPRING) this.addSpring(this.springs[index], i, rigid);
        else if (tag === ADJ_TET) this.addTet(this.tets[index], i);
        else this.addBend(this.bends[index], i);
      }
      if (this.grabbed?.body === i) this.addGrab(this.grabbed, rigid);
      if (rigid) changeTurn(H, f, J);
    }

    const inv = 1 / (h * h);
    const m = mass[i] * inv;
    H[0] += m;
    H[7] += m;
    H[14] += m;
    for (let k = 0; k < 3; k++) f[k] += m * toTarget[k];
    if (rigid) {
      // R I R^T / h^2 at x^t. A turn leaves the inertia about its own axis alone, so 1/2 dr I dr / h^2 is exactly the kinetic energy of the step.
      const qx = qt[4 * i];
      const qy = qt[4 * i + 1];
      const qz = qt[4 * i + 2];
      const qw = qt[4 * i + 3];
      const jx = inertia[o] * inv;
      const jy = inertia[o + 1] * inv;
      const jz = inertia[o + 2] * inv;
      const r00 = 1 - 2 * (qy * qy + qz * qz);
      const r01 = 2 * (qx * qy - qw * qz);
      const r02 = 2 * (qx * qz + qw * qy);
      const r10 = 2 * (qx * qy + qw * qz);
      const r11 = 1 - 2 * (qx * qx + qz * qz);
      const r12 = 2 * (qy * qz - qw * qx);
      const r20 = 2 * (qx * qz - qw * qy);
      const r21 = 2 * (qy * qz + qw * qx);
      const r22 = 1 - 2 * (qx * qx + qy * qy);
      const i00 = jx * r00 * r00 + jy * r01 * r01 + jz * r02 * r02;
      const i10 = jx * r10 * r00 + jy * r11 * r01 + jz * r12 * r02;
      const i11 = jx * r10 * r10 + jy * r11 * r11 + jz * r12 * r12;
      const i20 = jx * r20 * r00 + jy * r21 * r01 + jz * r22 * r02;
      const i21 = jx * r20 * r10 + jy * r21 * r11 + jz * r22 * r12;
      const i22 = jx * r20 * r20 + jy * r21 * r21 + jz * r22 * r22;
      H[21] += i00;
      H[27] += i10;
      H[28] += i11;
      H[33] += i20;
      H[34] += i21;
      H[35] += i22;
      f[3] += i00 * d0 + i10 * d1 + i20 * d2;
      f[4] += i10 * d0 + i11 * d1 + i21 * d2;
      f[5] += i20 * d0 + i21 * d1 + i22 * d2;
    }
    toTarget[3] = d0;
    toTarget[4] = d1;
    toTarget[5] = d2;
    const { manifolds } = this.contacts;
    for (let k = this.touchStart[i]; k < this.touchStart[i + 1]; k++) this.addManifold(manifolds[this.touchItems[k]], i, rigid);

    if (!solveLdlt(H, 6, rigid ? 6 : 3, f)) return;
    if (rigid) {
      for (let k = 0; k < 3; k++) dr[o + k] += f[3 + k];
      if (this.holdTurn(o)) {
        // The best translation for the turn that is left. The factors of H, which begin with the translation, tell how it follows.
        const { diff } = this;
        for (let r = 2; r >= 0; r--) {
          let sum = 0;
          for (let k = 0; k < 3; k++) sum -= H[6 * (3 + k) + r] * diff[k];
          for (let k = r + 1; k < 3; k++) sum -= H[6 * k + r] * f[3 + k];
          f[3 + r] = sum; // the turn has been read, its place is free
          f[r] += sum;
        }
      }
    }
    for (let k = 0; k < 3; k++) x[o + k] += f[k];
    this.refresh(i);
  }

  /**
   * Keeps dr within `turnMax` of the free turn of the step, and writes to `diff` what that took. Constraints may stop this turn anywhere on its
   * way, the segment [0, yr], but not lead further off it. The set is convex and holds both ends, so staying in it can only take energy away.
   */
  private holdTurn(o: number): boolean {
    const { yr, dr, diff } = this;
    const free = yr[o] * yr[o] + yr[o + 1] * yr[o + 1] + yr[o + 2] * yr[o + 2];
    const s = free > 0 ? clamp((dr[o] * yr[o] + dr[o + 1] * yr[o + 1] + dr[o + 2] * yr[o + 2]) / free, 0, 1) : 0;
    for (let k = 0; k < 3; k++) diff[k] = dr[o + k] - s * yr[o + k];
    const back = NUMERICS.turnMax / Math.sqrt(diff[0] * diff[0] + diff[1] * diff[1] + diff[2] * diff[2]) - 1;
    if (!(back < 0)) return false;
    for (let k = 0; k < 3; k++) dr[o + k] += diff[k] *= back;
    return true;
  }

  /** Adds one constraint row: force -force * J to f and k J^T J to H. */
  private addRow(jx: number, jy: number, jz: number, jrx: number, jry: number, jrz: number, force: number, k: number, rigid: boolean): void {
    const { f, H } = this;
    f[0] -= force * jx;
    f[1] -= force * jy;
    f[2] -= force * jz;
    const kx = k * jx;
    const ky = k * jy;
    const kz = k * jz;
    H[0] += kx * jx;
    H[6] += ky * jx;
    H[7] += ky * jy;
    H[12] += kz * jx;
    H[13] += kz * jy;
    H[14] += kz * jz;
    if (!rigid) return;
    f[3] -= force * jrx;
    f[4] -= force * jry;
    f[5] -= force * jrz;
    const rx = k * jrx;
    const ry = k * jry;
    const rz = k * jrz;
    H[18] += rx * jx;
    H[19] += rx * jy;
    H[20] += rx * jz;
    H[21] += rx * jrx;
    H[24] += ry * jx;
    H[25] += ry * jy;
    H[26] += ry * jz;
    H[27] += ry * jrx;
    H[28] += ry * jry;
    H[30] += rz * jx;
    H[31] += rz * jy;
    H[32] += rz * jz;
    H[33] += rz * jrx;
    H[34] += rz * jry;
    H[35] += rz * jrz;
  }

  /** Contact row values on the first-order expansion about x^t, regularised (Eq. 18) with about `wanted`, into contactC. */
  private evalContact(m: Manifold, o: number, wanted: number): void {
    const { dx, dr, contactC } = this;
    const { c, basis: e } = m;
    const a = 3 * m.bodyA;
    const b = 3 * m.bodyB;
    // Relative displacement of the two witness points: dxA + dthetaA x rA - dxB - dthetaB x rB
    const ax = c[o + RA];
    const ay = c[o + RA + 1];
    const az = c[o + RA + 2];
    const bx = c[o + RB];
    const by = c[o + RB + 1];
    const bz = c[o + RB + 2];
    let ux = dx[a] + (dr[a + 1] * az - dr[a + 2] * ay);
    let uy = dx[a + 1] + (dr[a + 2] * ax - dr[a] * az);
    let uz = dx[a + 2] + (dr[a] * ay - dr[a + 1] * ax);
    if (m.triangle < 0) {
      ux -= dx[b] + (dr[b + 1] * bz - dr[b + 2] * by);
      uy -= dx[b + 1] + (dr[b + 2] * bx - dr[b] * bz);
      uz -= dx[b + 2] + (dr[b] * by - dr[b + 1] * bx);
    } else {
      // A point of a triangle moves with its corners, each by its weight.
      const p = 3 * m.corners[0], q = 3 * m.corners[1], r = 3 * m.corners[2];
      ux -= bx * dx[p] + by * dx[q] + bz * dx[r];
      uy -= bx * dx[p + 1] + by * dx[q + 1] + bz * dx[r + 1];
      uz -= bx * dx[p + 2] + by * dx[q + 2] + bz * dx[r + 2];
    }
    // Errors inside the slop band are regularised like penetration; only a real gap may close within one step. What an impact has left beyond
    // the depth of any contact at rest is repaired as fast as the errors of other constraints, within reason.
    const gap = c[o + C0];
    const alpha = this.gentleAlpha(wanted, gap, NUMERICS.contactRepairMax);
    const extra = Math.min(NUMERICS.repairSpeed * this.h, (alpha - Math.min(alpha, this.alpha)) * Math.max(0, gap - NUMERICS.deepPenetration));
    contactC[0] = gap - alpha * Math.max(-this.params.contactSlop, gap) + extra + e[0] * ux + e[1] * uy + e[2] * uz;
    contactC[1] = (1 - alpha) * c[o + C0 + 1] + e[3] * ux + e[4] * uy + e[5] * uz;
    contactC[2] = (1 - alpha) * c[o + C0 + 2] + e[6] * ux + e[7] * uy + e[8] * uz;
  }

  /**
   * alpha for an error so large that it is repaired at `most` m/s and no faster. 0 is taken at its word, as in Fig. 15: all of the error at once. So does plain
   * VBD, and the second solve of post-stabilisation, which gives bodies no speed.
   */
  private gentleAlpha(alpha: number, error: number, most: number): number {
    return alpha > 0 ? Math.max(alpha, 1 - (most * this.h) / Math.max(Math.abs(error), 1e-20)) : 0;
  }

  /**
   * Change of a row's C if the body being solved went straight to its inertial target.
   *
   * It settles what happens to the one-sided rows (contacts, ropes, limits) that are open: no force now and no multiplier. Algorithm 1
   * keeps their stiffness in H all the same, which slows a body that is leaving. Never keeping it is worse: a body that was pushed
   * out too far falls back through the constraint, is pushed out again, and so on for ever while k grows. So an open row stays in
   * H exactly if the way to the inertial target would close it.
   */
  private approach(lx: number, ly: number, lz: number, ax: number, ay: number, az: number): number {
    const t = this.toTarget;
    return lx * t[0] + ly * t[1] + lz * t[2] + ax * t[3] + ay * t[4] + az * t[5];
  }

  private addManifold(m: Manifold, i: number, rigid: boolean): void {
    const avbd = this.params.method === 'avbd';
    const rescale = this.params.stiffnessRescaling;
    const { c, basis: e } = m;
    const isA = m.bodyA === i;
    // The corner of a triangle takes its weight's share of the force, and has no arm.
    const corner = isA || m.triangle < 0 ? -1 : m.corners[0] === i ? 0 : m.corners[1] === i ? 1 : 2;
    const arm = isA ? RA : RB;
    const C = this.contactC;
    for (let k = 0; k < m.count; k++) {
      const o = k * CONTACT_STRIDE;
      this.evalContact(m, o, avbd ? this.contactAlpha : 0);
      const ln = avbd ? c[o + LAMBDA] : 0;
      const plus = Math.min(c[o + KN] * C[0] + ln, NUMERICS.lambdaMax);
      const side = isA ? 1 : corner < 0 ? -1 : -c[o + RB + corner];
      if (side === 0) continue;
      const rx = corner < 0 ? c[o + arm] * side : 0;
      const ry = corner < 0 ? c[o + arm + 1] * side : 0;
      const rz = corner < 0 ? c[o + arm + 2] * side : 0;
      if (plus <= 0 && ln === 0) {
        const ahead = C[0] + this.approach(
          side * e[0], side * e[1], side * e[2], ry * e[2] - rz * e[1], rz * e[0] - rx * e[2], rx * e[1] - ry * e[0],
        );
        if (ahead <= 0) continue;
      }
      const normal = Math.max(0, plus);
      const kn = rescale && plus < 0 ? Math.abs(ln / C[0]) : c[o + KN];
      this.addRow(
        side * e[0], side * e[1], side * e[2], ry * e[2] - rz * e[1], rz * e[0] - rx * e[2], rx * e[1] - ry * e[0], normal, kn, rigid,
      );
      // The cone uses the multiplier of the last dual update: with lambda_n+ the bound would jump inside a sweep. Not so with Eq. 14: a
      // normal row that has come loose is then hardly stiff, and friction that outlives the pressure would shoot light bodies away.
      const bound = (c[o + STICK] === 1 ? m.muS : m.muD) * (avbd && !rescale ? ln : normal);
      if (bound <= 0) continue;
      const lt0 = avbd ? c[o + LAMBDA + 1] : 0;
      const lb0 = avbd ? c[o + LAMBDA + 2] : 0;
      let kt = c[o + KT];
      let lt = kt * C[1] + lt0;
      let lb = kt * C[2] + lb0;
      const size = Math.sqrt(lt * lt + lb * lb);
      if (size > bound) {
        lt *= bound / size;
        lb *= bound / size;
        // The secant stiffness of the whole force. Eq. 14 divides only the change of the force by C, which leaves a contact that keeps sliding
        // without any stiffness, and its friction then overshoots and drives the body.
        kt = Math.min(kt, bound / Math.sqrt(C[1] * C[1] + C[2] * C[2]));
      }
      this.addRow(
        side * e[3], side * e[4], side * e[5], ry * e[5] - rz * e[4], rz * e[3] - rx * e[5], rx * e[4] - ry * e[3], lt, kt, rigid,
      );
      this.addRow(
        side * e[6], side * e[7], side * e[8], ry * e[8] - rz * e[7], rz * e[6] - rx * e[8], rx * e[7] - ry * e[6], lb, kt, rigid,
      );
    }
  }

  private addJoint(j: JointState, i: number, rigid: boolean): void {
    if (j.broken) return;
    this.jointForces(j);
    const { rowOn, rowErr, rowRaw, rowForce, rowLin } = this;
    const isA = j.a === i;
    const s = isA ? 1 : -1;
    const ang = isA ? this.rowAngA : this.rowAngB;
    // Total linear force, for the geometric stiffness below.
    let fx = 0;
    let fy = 0;
    let fz = 0;
    const cone = j.angular.type === 'cone';
    for (let r = 0; r < JOINT_ROWS; r++) {
      if (!rowOn[r] || (cone && (r === 4 || r === 5))) continue;
      const C = rowErr[r];
      const force = rowForce[r];
      const lambda = rowStiffness(j, r) === Infinity && this.params.method === 'avbd' ? j.lambda[r] : 0;
      const lx = rowLin[3 * r];
      const ly = rowLin[3 * r + 1];
      const lz = rowLin[3 * r + 2];
      const open = force === 0 && lambda === 0 && rowRaw[r] !== 0;
      if (open) {
        const ahead = C + this.approach(s * lx, s * ly, s * lz, ang[3 * r], ang[3 * r + 1], ang[3 * r + 2]);
        if (clamp(ahead, j.lo[r], j.hi[r]) === 0) continue;
      }
      let k = j.k[r];
      const within = clamp(rowRaw[r], j.lo[r], j.hi[r]);
      if (this.params.stiffnessRescaling && !open && within !== rowRaw[r] && C !== 0) k = Math.abs((within - lambda) / C);
      if (r !== MOTOR_ROW) k /= r < 3 ? this.overLin : this.overAng;
      this.addRow(s * lx, s * ly, s * lz, ang[3 * r], ang[3 * r + 1], ang[3 * r + 2], force, k, rigid);
      fx += force * lx;
      fy += force * ly;
      fz += force * lz;
    }
    if (rigid) {
      this.addArmStiffness(fx, fy, fz, isA ? this.armA : this.armB);
      if (cone && rowOn[4]) this.addSwing(j, ang);
    }
  }

  /**
   * C, k C + lambda and the force of every row at the current iterate (Eq. 18, 13).
   *
   * The strength of a joint is a bound as well, on the length of its force and on that of its torque: a weld cannot pass on more than what
   * breaks it. Checked only after the solve, it would hold against anything for one more step, and since an impact is over within a step or two,
   * everything behind it would take the full blow and break too (docs/NUMERICS.md, "Breaking"). The stiffness of an overloaded joint is that
   * of the force it is left with, as for sliding friction; at full stiffness the bodies would be slow to notice that it gives way.
   */
  private jointForces(j: JointState): void {
    this.evalJoint(j);
    const { rowOn, rowC, rowErr, rowRaw, rowForce } = this;
    const avbd = this.params.method === 'avbd';
    for (let r = 0; r < JOINT_ROWS; r++) {
      let C = 0;
      let raw = 0;
      if (rowOn[r]) {
        const hard = rowStiffness(j, r) === Infinity;
        C = this.regularised(j, r, rowC[r], hard);
        raw = j.k[r] * C + (hard && avbd ? j.lambda[r] : 0);
      }
      rowErr[r] = C;
      rowRaw[r] = raw;
      rowForce[r] = clamp(raw, j.lo[r], j.hi[r]);
    }
    if (j.angular.type === 'cone' && rowOn[4]) {
      this.evalSwing(j);
      rowForce[4] = this.swing.forceY;
      rowForce[5] = this.swing.forceZ;
    }
    // The motor's torque acts through the shaft, along the free axis, and does not strain the joint.
    const l = rowForce;
    this.overLin = Math.max(1, Math.sqrt(l[0] * l[0] + l[1] * l[1] + l[2] * l[2]) / j.desc.breakForce);
    this.overAng = Math.max(1, Math.sqrt(l[3] * l[3] + l[4] * l[4] + l[5] * l[5]) / j.desc.breakTorque);
    if (this.overLin > 1) for (let r = 0; r < 3; r++) l[r] /= this.overLin;
    if (this.overAng > 1) for (let r = 3; r < MOTOR_ROW; r++) l[r] /= this.overAng;
  }

  /**
   * Swing limit |t| <= swing, where the tilt t is the rotation vector that takes A's axis to B's, a vector in the y-z plane of A's
   * frame. Its multiplier is a vector too, and Eq. 13 becomes the projection
   *
   *     raw = k t + lambda,    lambda+ = raw max(0, 1 - k swing / |raw|),
   *
   * which is k (|t| - swing) + |lambda| along t once lambda is aligned with it. A scalar multiplier along t / |t| does not work: that
   * direction flips where the axes align, and since |t| - swing >= -swing, a force left over from an impact is released
   * ever more slowly the tighter the cone. It then throws the limb from side to side. Writes swingForce and the Hessian weight across raw.
   */
  private evalSwing(j: JointState): void {
    const { rowC, swing: out } = this;
    const limit = (j.angular as { swing: number }).swing;
    const hard = j.desc.angularStiffness === Infinity && this.params.method === 'avbd';
    const relax = hard ? this.alpha : 0;
    const ty = rowC[4] - relax * j.c0[4];
    const tz = rowC[5] - relax * j.c0[5];
    const ly = hard ? j.lambda[4] : 0;
    const lz = hard ? j.lambda[5] : 0;
    const k = j.k[4];
    const ry = k * ty + ly;
    const rz = k * tz + lz;
    const size = Math.sqrt(ry * ry + rz * rz);
    const share = size > k * limit ? 1 - (k * limit) / size : 0;
    out.forceY = share * ry;
    out.forceZ = share * rz;
    out.dirY = size > 0 ? ry / size : 0;
    out.dirZ = size > 0 ? rz / size : 0;
    out.share = share;
    out.held = ly !== 0 || lz !== 0;
    out.error = Math.sqrt(ty * ty + tz * tz) - limit;
    out.tiltY = ty;
    out.tiltZ = tz;
  }

  private addSwing(j: JointState, ang: Float64Array): void {
    const { swing, rowForce } = this; // jointForces has evaluated them
    let { dirY: y, dirZ: z } = swing;
    let k = j.k[4] / this.overAng;
    if (swing.share === 0 && !swing.held) {
      const aheadY = swing.tiltY + this.approach(0, 0, 0, ang[12], ang[13], ang[14]);
      const aheadZ = swing.tiltZ + this.approach(0, 0, 0, ang[15], ang[16], ang[17]);
      const tilt = Math.hypot(aheadY, aheadZ);
      if (tilt <= (j.angular as { swing: number }).swing) return;
      y = aheadY / tilt;
      z = aheadZ / tilt;
    } else if (this.params.stiffnessRescaling && swing.share === 0 && swing.error !== 0) k = Math.min(k, Math.hypot(j.lambda[4], j.lambda[5]) / Math.abs(swing.error));
    const force = rowForce[4] * y + rowForce[5] * z;
    // The derivative of the projection is k along raw and k share across it. The latter is the geometric stiffness lambda / |t|.
    this.addRow(0, 0, 0, y * ang[12] + z * ang[15], y * ang[13] + z * ang[16], y * ang[14] + z * ang[17], force, k, true);
    this.addRow(0, 0, 0, y * ang[15] - z * ang[12], y * ang[16] - z * ang[13], y * ang[17] - z * ang[14], 0, k * swing.share, true);
  }

  /**
   * Geometric stiffness of a force F acting on an anchor at arm r (Sec. 3.5). From the second-order term of the rotated
   * arm, 1/2 t x (t x r), the Hessian of F . R(t) r is G = 1/2 (F r^T + r F^T) - (F . r) I. Its column norms go on the
   * diagonal. The norms do not depend on the sign of F, so the same code serves both bodies.
   */
  private addArmStiffness(fx: number, fy: number, fz: number, r: Float64Array): void {
    const { H } = this;
    const [rx, ry, rz] = r;
    const d = fx * rx + fy * ry + fz * rz;
    const xy = 0.5 * (fx * ry + fy * rx);
    const xz = 0.5 * (fx * rz + fz * rx);
    const yz = 0.5 * (fy * rz + fz * ry);
    const xx = fx * rx - d;
    const yy = fy * ry - d;
    const zz = fz * rz - d;
    H[21] += Math.sqrt(xx * xx + xy * xy + xz * xz);
    H[28] += Math.sqrt(xy * xy + yy * yy + yz * yz);
    H[35] += Math.sqrt(xz * xz + yz * yz + zz * zz);
  }

  /** C, tension and stiffness of a spring, rope or rod at the current iterate. Like a joint, it passes on no more than what breaks it. */
  private springForce(s: SpringState): void {
    const { pull, params, h } = this;
    const { mode, breakForce } = s.desc;
    const error = this.evalSpring(s);
    const hard = mode !== 'spring' && params.method === 'avbd';
    const old = mode === 'rope' ? Math.max(0, s.c0) : s.c0;
    pull.C = hard ? error - this.gentleAlpha(this.alpha, old, NUMERICS.linkRepairMax) * old : error;
    // Implicit damper: c times the rate of extension since x^t. As a potential c / 2h (len - len^t)^2 it can only remove energy.
    const damp = mode === 'spring' ? s.desc.damping / h : 0;
    pull.raw = s.k * pull.C + (hard ? s.lambda : 0) + damp * (error - s.c0);
    const force = mode === 'rope' ? Math.max(0, pull.raw) : pull.raw;
    pull.over = Math.max(1, Math.abs(force) / breakForce);
    pull.force = clamp(force / pull.over, -NUMERICS.lambdaMax, NUMERICS.lambdaMax);
    pull.k = (s.k + damp) / pull.over;
  }

  private addSpring(s: SpringState, i: number, rigid: boolean): void {
    if (s.broken) return;
    this.springForce(s);
    const { C, raw, force, k } = this.pull;
    const length = this.springLength;
    if (length < 1e-9) return;
    const isA = s.a === i;
    const side = isA ? 1 : -1;
    const arm = isA ? this.armA : this.armB;
    const [nx, ny, nz] = this.springN;
    const jx = side * nx;
    const jy = side * ny;
    const jz = side * nz;
    const tx = arm[1] * jz - arm[2] * jy;
    const ty = arm[2] * jx - arm[0] * jz;
    const tz = arm[0] * jy - arm[1] * jx;
    const idle = s.desc.mode === 'rope' && raw <= 0 && (s.lambda === 0 || this.params.method === 'vbd');
    if (idle && C + this.approach(jx, jy, jz, tx, ty, tz) <= 0) return;
    this.addRow(jx, jy, jz, tx, ty, tz, force, k, rigid);
    // Turning the spring: force / length * (I - n n^T) on the anchor. The projector's column norms are sqrt(1 - n_c^2).
    const { H } = this;
    const g = Math.abs(force) / length;
    H[0] += g * Math.sqrt(Math.max(0, 1 - nx * nx));
    H[7] += g * Math.sqrt(Math.max(0, 1 - ny * ny));
    H[14] += g * Math.sqrt(Math.max(0, 1 - nz * nz));
    if (rigid) {
      // The same term seen through the arm, plus the turning of the arm itself. Its diagonal, which can be 0.68 of the column norm of Sec. 3.5.
      const [rx, ry, rz] = arm;
      H[21] += g * (ry * ry + rz * rz);
      H[28] += g * (rx * rx + rz * rz);
      H[35] += g * (rx * rx + ry * ry);
      this.addArmStiffness(force * nx, force * ny, force * nz, arm);
    }
  }

  private addTet(t: TetState, i: number): void {
    const { f, H, h } = this;
    const { g, volume, desc } = t;
    const F = this.tetF;
    const cof = this.tetCof;
    const det = this.evalTet(t);
    const which = t.v.indexOf(i);
    const gx = g[3 * which];
    const gy = g[3 * which + 1];
    const gz = g[3 * which + 2];
    // Stable Neo-Hookean. Writing the volumetric force as k (J - 1) - mu keeps the rest shape stress free for every
    // value of the ramped stiffness k, and equals lambda (J - 1 - mu / lambda) once k has reached lambda.
    const pressure = volume * (t.k * (det - 1) - desc.mu);
    const shear = volume * desc.mu;
    const jx = cof[0] * gx + cof[1] * gy + cof[2] * gz;
    const jy = cof[3] * gx + cof[4] * gy + cof[5] * gz;
    const jz = cof[6] * gx + cof[7] * gy + cof[8] * gz;
    const isotropic = shear * (gx * gx + gy * gy + gz * gz);
    const k = volume * t.k;
    // F g_i, the direction in which this vertex stretches the element.
    const sx = F[0] * gx + F[1] * gy + F[2] * gz;
    const sy = F[3] * gx + F[4] * gy + F[5] * gz;
    const sz = F[6] * gx + F[7] * gy + F[8] * gz;
    f[0] -= shear * sx + pressure * jx;
    f[1] -= shear * sy + pressure * jy;
    f[2] -= shear * sz + pressure * jz;
    H[0] += isotropic + k * jx * jx;
    H[6] += k * jy * jx;
    H[7] += isotropic + k * jy * jy;
    H[12] += k * jz * jx;
    H[13] += k * jz * jy;
    H[14] += isotropic + k * jz * jz;
    if (desc.damping === 0) return;

    // Stiffness-proportional damping; `damping` is a time in seconds. It acts on the rates of the Green strain,
    // sym(F^T dF), and of det F. Damping each vertex against x^t, as VBD (Sec. 3.3) does, would also brake a body that
    // merely falls or spins.
    const D = this.tetRate;
    D.fill(0);
    const { dx } = this;
    for (let c = 0; c < 4; c++) {
      const o = 3 * t.v[c];
      for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) D[3 * r + s] += dx[o + r] * g[3 * c + s];
    }
    // a = (F^T dF + dF^T F) g_i, then F a.
    const px = D[0] * gx + D[1] * gy + D[2] * gz;
    const py = D[3] * gx + D[4] * gy + D[5] * gz;
    const pz = D[6] * gx + D[7] * gy + D[8] * gz;
    const ax = F[0] * px + F[3] * py + F[6] * pz + D[0] * sx + D[3] * sy + D[6] * sz;
    const ay = F[1] * px + F[4] * py + F[7] * pz + D[1] * sx + D[4] * sy + D[7] * sz;
    const az = F[2] * px + F[5] * py + F[8] * pz + D[2] * sx + D[5] * sy + D[8] * sz;
    const rate = desc.damping / h;
    const eta = rate * shear;
    const kd = rate * k;
    // dJ to first order: cof F : dF
    let dj = 0;
    for (let c = 0; c < 9; c++) dj += cof[c] * D[c];
    f[0] -= eta * (F[0] * ax + F[1] * ay + F[2] * az) + kd * dj * jx;
    f[1] -= eta * (F[3] * ax + F[4] * ay + F[5] * az) + kd * dj * jy;
    f[2] -= eta * (F[6] * ax + F[7] * ay + F[8] * az) + kd * dj * jz;
    const gg = gx * gx + gy * gy + gz * gz;
    H[0] += eta * (gg * (F[0] * F[0] + F[1] * F[1] + F[2] * F[2]) + sx * sx) + kd * jx * jx;
    H[6] += eta * (gg * (F[3] * F[0] + F[4] * F[1] + F[5] * F[2]) + sy * sx) + kd * jy * jx;
    H[7] += eta * (gg * (F[3] * F[3] + F[4] * F[4] + F[5] * F[5]) + sy * sy) + kd * jy * jy;
    H[12] += eta * (gg * (F[6] * F[0] + F[7] * F[1] + F[8] * F[2]) + sz * sx) + kd * jz * jx;
    H[13] += eta * (gg * (F[6] * F[3] + F[7] * F[4] + F[8] * F[5]) + sz * sy) + kd * jz * jy;
    H[14] += eta * (gg * (F[6] * F[6] + F[7] * F[7] + F[8] * F[8]) + sz * sz) + kd * jz * jz;
  }

  /** None of the springs that a bend element lies on is broken. */
  private isWhole(b: BendDesc): boolean { return !b.springs.some((s) => this.springs[s]?.broken); }

  /** E = k/2 |s|^2 + k d/2h |s - s^t|^2 with s = sum w_i x_i. Quadratic, so the block is exact and the step cannot overshoot. */
  private addBend(b: BendDesc, i: number): void {
    if (!this.isWhole(b)) return;
    const { bodies, weights, stiffness } = b;
    const { f, H, dx } = this;
    const { xt } = this.bodies;
    const rate = (stiffness * b.damping) / this.h;
    const own = weights[bodies.indexOf(i)];
    const k = (stiffness + rate) * own * own;
    for (let r = 0; r < 3; r++) {
      let before = 0;
      let change = 0;
      for (let c = 0; c < 4; c++) {
        before += weights[c] * xt[3 * bodies[c] + r];
        change += weights[c] * dx[3 * bodies[c] + r];
      }
      f[r] -= own * (stiffness * (before + change) + rate * change);
      H[7 * r] += k;
    }
  }

  private addGrab(g: Grab, rigid: boolean): void {
    const { x, q, xt, qt } = this.bodies;
    const i = g.body;
    const r = this.armA;
    rotateInto(q, 4 * i, g.local, r);
    const before = this.armB;
    rotateInto(qt, 4 * i, g.local, before);
    const px = x[3 * i] + r[0] - g.target[0];
    const py = x[3 * i + 1] + r[1] - g.target[1];
    const pz = x[3 * i + 2] + r[2] - g.target[2];
    const c = g.damping / this.h;
    let fx = g.stiffness * px + c * (x[3 * i] + r[0] - xt[3 * i] - before[0]);
    let fy = g.stiffness * py + c * (x[3 * i + 1] + r[1] - xt[3 * i + 1] - before[1]);
    let fz = g.stiffness * pz + c * (x[3 * i + 2] + r[2] - xt[3 * i + 2] - before[2]);
    let k = g.stiffness + c;
    const size = Math.hypot(fx, fy, fz);
    if (size > g.maxForce) {
      // Beyond its limit the spring pulls with constant force, and the matching secant stiffness is smaller (cf. Eq. 14).
      const s = g.maxForce / size;
      fx *= s;
      fy *= s;
      fz *= s;
      k *= s;
    }
    this.addRow(1, 0, 0, 0, r[2], -r[1], fx, k, rigid);
    this.addRow(0, 1, 0, -r[2], 0, r[0], fy, k, rigid);
    this.addRow(0, 0, 1, r[1], -r[0], 0, fz, k, rigid);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Dual step

  /** Eq. 18 for a joint row. A limit is regularised only while it is violated. */
  private regularised(j: JointState, r: number, value: number, hard: boolean): number {
    if (!hard || r === MOTOR_ROW || this.params.method === 'vbd') return value;
    const c0 = j.c0[r];
    if ((j.lo[r] === 0 && c0 < 0) || (j.hi[r] === 0 && c0 > 0)) return value;
    return value - (r < 3 ? this.gentleAlpha(this.alpha, j.apart, NUMERICS.linkRepairMax) : this.alpha) * c0;
  }

  /** Eq. 12 and 16 in units of S per rampLength (1 m, or 1 rad for angular rows). */
  private ramp(k: number, scale: number, C: number, target = Infinity): number {
    const p = this.params;
    return Math.min(p.kMax, target, k + (p.beta * scale * Math.abs(C)) / NUMERICS.rampLength);
  }

  /**
   * Algorithm 1, lines 26 to 35. With `update` false it only records errors and forces. `last` marks the final call of the
   * main solve. Only that one decides between static and dynamic friction: earlier iterations do not know the normal force yet,
   * and a box resting on a slope would be released before its weight arrives.
   */
  private dual(update: boolean, last: boolean): void {
    const avbd = this.params.method === 'avbd';
    const C = this.contactC;
    for (let i = 0; i < this.contacts.count; i++) {
      const m = this.contacts.manifolds[i];
      const { c } = m;
      for (let k = 0; k < m.count; k++) {
        const o = k * CONTACT_STRIDE;
        this.evalContact(m, o, 0);
        c[o + ERR] = C[0];
        c[o + ERR + 1] = C[1];
        c[o + ERR + 2] = C[2];
        if (avbd && !update) continue;
        if (avbd) this.evalContact(m, o, this.contactAlpha);
        const raw = c[o + KN] * C[0] + (avbd ? c[o + LAMBDA] : 0);
        const normal = clamp(raw, 0, NUMERICS.lambdaMax);
        c[o + LAMBDA] = normal;
        if (avbd && normal > 0 && normal < NUMERICS.lambdaMax) c[o + KN] = this.ramp(c[o + KN], m.massScale, C[0]);
        const bound = (c[o + STICK] === 1 ? m.muS : m.muD) * normal;
        let lt = c[o + KT] * C[1] + (avbd ? c[o + LAMBDA + 1] : 0);
        let lb = c[o + KT] * C[2] + (avbd ? c[o + LAMBDA + 2] : 0);
        const size = Math.sqrt(lt * lt + lb * lb);
        if (normal === 0) {
          // Open: whatever touches here next starts afresh.
          lt = 0;
          lb = 0;
          c[o + ERR + 1] = 0;
          c[o + ERR + 2] = 0;
          if (last) c[o + STICK] = 1;
        } else if (size > bound) {
          lt *= bound / size;
          lb *= bound / size;
          if (last) c[o + STICK] = 0;
        } else {
          if (last) c[o + STICK] = 1;
          if (avbd) c[o + KT] = this.ramp(c[o + KT], m.massScale, Math.sqrt(C[1] * C[1] + C[2] * C[2]));
        }
        c[o + LAMBDA + 1] = lt;
        c[o + LAMBDA + 2] = lb;
      }
    }

    for (const j of this.joints) {
      if (j.broken) continue;
      this.jointForces(j);
      if (!avbd || update) j.overloaded = this.overLin > 1 || this.overAng > 1;
      const cone = j.angular.type === 'cone' && this.rowOn[4] === 1;
      if (cone) {
        j.err[4] = Math.hypot(this.rowC[4], this.rowC[5]) - (j.angular as { swing: number }).swing;
        j.err[5] = 0;
        if (!avbd || update) {
          j.lambda[4] = this.rowForce[4];
          j.lambda[5] = this.rowForce[5];
          if (avbd && this.swing.share > 0 && this.overAng === 1) j.k[4] = j.k[5] = this.ramp(j.k[4], this.stiffnessUnit ?? j.angScale, this.swing.error, rowStiffness(j, 4));
        }
      }
      let across = 0;
      for (let r = 0; r < JOINT_ROWS; r++) {
        if (!this.rowOn[r] || (cone && (r === 4 || r === 5))) continue;
        j.err[r] = this.rowC[r];
        if (avbd && !update) continue;
        const C = this.rowErr[r];
        j.lambda[r] = this.rowForce[r];
        // A row at one of its bounds keeps its stiffness.
        if (!avbd || (r !== MOTOR_ROW && (r < 3 ? this.overLin : this.overAng) > 1)) continue;
        if (j.locked && (r === 1 || r === 2)) {
          if (r === 2) j.k[1] = j.k[2] = this.ramp(j.k[2], this.stiffnessUnit ?? j.massScale, Math.sqrt(across * across + C * C));
          else across = C;
        } else if (this.rowForce[r] === this.rowRaw[r]) j.k[r] = this.ramp(j.k[r], this.stiffnessUnit ?? (r < 3 ? j.massScale : j.angScale), C, rowStiffness(j, r));
      }
    }

    for (const s of this.springs) {
      if (s.broken) continue;
      this.springForce(s);
      const { pull } = this;
      s.err = this.springLength - s.rest;
      if (avbd && !update) continue;
      s.lambda = pull.force;
      s.overloaded = pull.over > 1;
      if (avbd && pull.force === pull.raw) s.k = this.ramp(s.k, this.stiffnessUnit ?? s.massScale, pull.C, s.desc.mode === 'spring' ? s.desc.stiffness : Infinity);
    }

    for (const t of this.tets) {
      t.det = this.evalTet(t);
      if (avbd && update) t.k = this.ramp(t.k, t.scale, t.det - 1, t.desc.lambda);
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Finish

  /** Line 37. The rotation vector is the turn of the step, however large, so free spin keeps its speed. */
  private finishVelocities(): void {
    const { bodies, h, dr, params: p } = this;
    const { x, xt, v, w, vPrev } = bodies;
    const lin = 1 / (1 + p.linearDamping * h);
    const ang = 1 / (1 + p.angularDamping * h);
    for (const i of this.order) {
      const o = 3 * i;
      for (let k = 0; k < 3; k++) {
        vPrev[o + k] = v[o + k];
        v[o + k] = ((x[o + k] - xt[o + k]) / h) * lin;
        w[o + k] = (dr[o + k] / h) * ang;
      }
    }
  }

  private breakOverloaded(): void {
    let broke = false;
    for (const j of this.joints) {
      if (j.broken) continue;
      if (!j.overloaded) continue;
      const { desc } = j;
      j.broken = broke = true;
      j.lambda.fill(0);
      j.err.fill(0);
      if (!desc.collide && !this.joints.some((o) => !o.broken && !o.desc.collide && samePair(o, j))) this.contacts.allowPair(j.a, j.b);
    }
    for (const s of this.springs) {
      if (s.broken || !s.overloaded) continue;
      s.broken = broke = true;
      s.lambda = 0;
      s.err = 0;
    }
    if (broke) this.weigh();
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Constraint functions

  /** Evaluates C* and the Jacobians of every active row of a joint at the current iterate. */
  private evalJoint(j: JointState): void {
    const { x, q } = this.bodies;
    const { rowOn, rowC, rowLin, rowAngA, rowAngB, armA: rA, armB: rB } = this;
    const { desc, angular } = j;
    const a = j.a;
    const b = j.b;
    rowOn.fill(0);
    rotateInto(q, 4 * a, desc.anchorA, rA);
    rotateInto(q, 4 * b, desc.anchorB, rB);
    const d0 = x[3 * a] - x[3 * b] + rA[0] - rB[0];
    const d1 = x[3 * a + 1] - x[3 * b + 1] + rA[1] - rB[1];
    const d2 = x[3 * a + 2] - x[3 * b + 2] + rA[2] - rB[2];
    multiply(q, 4 * a, desc.frameA, frameA);
    // Columns of A's joint frame in world axes.
    const [ax, ay, az, aw] = frameA;
    axes[0] = 1 - 2 * (ay * ay + az * az);
    axes[1] = 2 * (ax * ay + aw * az);
    axes[2] = 2 * (ax * az - aw * ay);
    axes[3] = 2 * (ax * ay - aw * az);
    axes[4] = 1 - 2 * (ax * ax + az * az);
    axes[5] = 2 * (ay * az + aw * ax);
    axes[6] = 2 * (ax * az + aw * ay);
    axes[7] = 2 * (ay * az - aw * ax);
    axes[8] = 1 - 2 * (ax * ax + ay * ay);

    const lines = j.locked ? j.basis : axes;
    // Axes that turn with A add -d to its lever arm.
    const ahead = j.locked ? 0 : 1;
    const px = rA[0] - ahead * d0;
    const py = rA[1] - ahead * d1;
    const pz = rA[2] - ahead * d2;
    for (let r = 0; r < 3; r++) {
      if (!desc.linear[r] && (r !== 0 || !desc.sliderLimit)) continue;
      const nx = lines[3 * r];
      const ny = lines[3 * r + 1];
      const nz = lines[3 * r + 2];
      rowOn[r] = 1;
      rowC[r] = nx * d0 + ny * d1 + nz * d2 - j.offset[r];
      rowLin[3 * r] = nx;
      rowLin[3 * r + 1] = ny;
      rowLin[3 * r + 2] = nz;
      rowAngA[3 * r] = py * nz - pz * ny;
      rowAngA[3 * r + 1] = pz * nx - px * nz;
      rowAngA[3 * r + 2] = px * ny - py * nx;
      rowAngB[3 * r] = -(rB[1] * nz - rB[2] * ny);
      rowAngB[3 * r + 1] = -(rB[2] * nx - rB[0] * nz);
      rowAngB[3 * r + 2] = -(rB[0] * ny - rB[1] * nx);
    }
    if (angular.type === 'free' || j.angScale === 0) return;

    multiply(q, 4 * b, desc.frameB, frameB);
    if (angular.type === 'fixed') {
      rotationBetween(frameA, frameB, 0, this.diff);
      const [ex, ey, ez] = this.diff;
      for (let r = 0; r < 3; r++) {
        const nx = axes[3 * r];
        const ny = axes[3 * r + 1];
        const nz = axes[3 * r + 2];
        this.angularRow(j, 3 + r, nx * ex + ny * ey + nz * ez, nx, ny, nz, -1);
      }
      return;
    }

    // Hinge axis of B, and the cross product of both hinge axes.
    const [bx, by, bz, bw] = frameB;
    const hx = 1 - 2 * (by * by + bz * bz);
    const hy = 2 * (bx * by + bw * bz);
    const hz = 2 * (bx * bz - bw * by);
    const cx = axes[1] * hz - axes[2] * hy;
    const cy = axes[2] * hx - axes[0] * hz;
    const cz = axes[0] * hy - axes[1] * hx;
    // Twist of B relative to A about x, from the relative rotation conj(frameA) * frameB.
    const relX = aw * bx - ax * bw - ay * bz + az * by;
    const relW = aw * bw + ax * bx + ay * by + az * bz;
    let angle = 2 * Math.atan2(relX, relW);
    const range = angular.type === 'cone' ? angular.twist : angular.limit;
    const middle = range ? (range[0] + range[1]) / 2 : 0;
    angle -= 2 * Math.PI * Math.round((angle - middle) / (2 * Math.PI));
    this.jointAngle = angle;
    const cosine = axes[0] * hx + axes[1] * hy + axes[2] * hz;
    // Exact gradient of the twist angle: (xA + xB) / (1 + xA . xB), which is xA while the axes agree.
    const t = 1 / Math.max(0.05, 1 + cosine);
    const tx = (axes[0] + hx) * t;
    const ty = (axes[1] + hy) * t;
    const tz = (axes[2] + hz) * t;

    if (angular.type === 'hinge') {
      for (let r = 1; r < 3; r++) {
        const nx = axes[3 * r];
        const ny = axes[3 * r + 1];
        const nz = axes[3 * r + 2];
        // a_i . (xB x xA)
        this.angularRow(j, 3 + r, -(nx * cx + ny * cy + nz * cz), nx, ny, nz, -1);
      }
      if (angular.limit) this.angularRow(j, 3, angle, tx, ty, tz, 1);
      if (angular.motor) {
        const travel = angle - j.phi0;
        this.angularRow(j, MOTOR_ROW, travel - 2 * Math.PI * Math.round(travel / (2 * Math.PI)), tx, ty, tz, 1);
      }
      return;
    }
    this.angularRow(j, 3, angle, tx, ty, tz, 1);
    // Swing: the tilt vector t = angle * u with u = xA x xB / |xA x xB|, measured along the y and z axes of A's frame.
    const sine = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const [yx, yy, yz, zx, zy, zz] = axes.subarray(3);
    if (sine < 1e-6) {
      // Aligned axes, where t = xA x xB. Exactly opposite ones have no preferred way back, so take any.
      const back = cosine < 0;
      this.angularRow(j, 4, back ? Math.PI : cx * yx + cy * yy + cz * yz, yx, yy, yz, 1);
      this.angularRow(j, 5, back ? 0 : cx * zx + cy * zy + cz * zz, zx, zy, zz, 1);
      return;
    }
    const swing = Math.atan2(sine, cosine);
    const ux = cx / sine;
    const uy = cy / sine;
    const uz = cz / sine;
    const alongY = ux * yx + uy * yy + uz * yz;
    const alongZ = ux * zx + uy * zy + uz * zz;
    // Turning about u changes the angle; turning about xB x u moves u around the cone, by swing / sin(swing) per radian.
    const stretch = Math.min(swing / sine, MAX_STRETCH);
    const dx = stretch * (hy * uz - hz * uy);
    const dy = stretch * (hz * ux - hx * uz);
    const dz = stretch * (hx * uy - hy * ux);
    this.angularRow(j, 4, swing * alongY, alongY * ux - alongZ * dx, alongY * uy - alongZ * dy, alongY * uz - alongZ * dz, 1);
    this.angularRow(j, 5, swing * alongZ, alongZ * ux + alongY * dx, alongZ * uy + alongY * dy, alongZ * uz + alongY * dz, 1);
  }

  /** Writes an angular row that acts on A with -sign * axis and on B with +sign * axis. */
  private angularRow(j: JointState, r: number, value: number, nx: number, ny: number, nz: number, sign: number): void {
    const { rowAngA, rowAngB } = this;
    this.rowOn[r] = 1;
    this.rowC[r] = value - j.offset[r];
    rowAngA[3 * r] = -(rowAngB[3 * r] = sign * nx);
    rowAngA[3 * r + 1] = -(rowAngB[3 * r + 1] = sign * ny);
    rowAngA[3 * r + 2] = -(rowAngB[3 * r + 2] = sign * nz);
  }

  /** Length error of a spring. Writes its direction (B to A), length and arms. */
  private evalSpring(s: SpringState): number {
    const { x, q } = this.bodies;
    const { armA, armB, springN: n } = this;
    const { desc, a, b } = s;
    rotateInto(q, 4 * a, desc.anchorA, armA);
    rotateInto(q, 4 * b, desc.anchorB, armB);
    const dx = x[3 * a] - x[3 * b] + armA[0] - armB[0];
    const dy = x[3 * a + 1] - x[3 * b + 1] + armA[1] - armB[1];
    const dz = x[3 * a + 2] - x[3 * b + 2] + armA[2] - armB[2];
    const length = (this.springLength = Math.sqrt(dx * dx + dy * dy + dz * dz));
    const inv = length > 1e-9 ? 1 / length : 0;
    n[0] = dx * inv;
    n[1] = dy * inv;
    n[2] = dz * inv;
    return length - s.rest;
  }

  /** Deformation gradient, its cofactor matrix (row-major) and det F. */
  private evalTet(t: TetState): number {
    const { x } = this.bodies;
    const { g, v } = t;
    const F = this.tetF;
    const c = this.tetCof;
    const o = 3 * v[0];
    F.fill(0);
    // The gradients sum to zero, so positions relative to vertex 0 give the same F without large offsets.
    for (let i = 1; i < 4; i++) {
      const p = 3 * v[i];
      for (let r = 0; r < 3; r++) {
        const e = x[p + r] - x[o + r];
        F[3 * r] += e * g[3 * i];
        F[3 * r + 1] += e * g[3 * i + 1];
        F[3 * r + 2] += e * g[3 * i + 2];
      }
    }
    c[0] = F[4] * F[8] - F[5] * F[7];
    c[1] = F[5] * F[6] - F[3] * F[8];
    c[2] = F[3] * F[7] - F[4] * F[6];
    c[3] = F[2] * F[7] - F[1] * F[8];
    c[4] = F[0] * F[8] - F[2] * F[6];
    c[5] = F[1] * F[6] - F[0] * F[7];
    c[6] = F[1] * F[5] - F[2] * F[4];
    c[7] = F[2] * F[3] - F[0] * F[5];
    c[8] = F[0] * F[4] - F[1] * F[3];
    return F[0] * c[0] + F[1] * c[1] + F[2] * c[2];
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Body helpers

  /** Brings dx and the rotation up to date after x or dr of a body have changed. */
  private refresh(i: number): void {
    const { x, xt, q, qt } = this.bodies;
    const { dx, dr } = this;
    const o = 3 * i;
    for (let k = 0; k < 3; k++) dx[o + k] = x[o + k] - xt[o + k];
    const [rx, ry, rz] = [dr[o], dr[o + 1], dr[o + 2]];
    const angle = Math.sqrt(rx * rx + ry * ry + rz * rz);
    const s = angle > 1e-8 ? Math.sin(angle / 2) / angle : 0.5;
    premultiply(rx * s, ry * s, rz * s, Math.cos(angle / 2), qt, 4 * i, q);
  }

  private toBody(i: number, x: number, y: number, z: number): void {
    const q = this.bodies.q;
    const o = 4 * i;
    rotateRaw(-q[o], -q[o + 1], -q[o + 2], q[o + 3], x, y, z, this.spin);
  }

  private toWorld(i: number, x: number, y: number, z: number): void {
    const q = this.bodies.q;
    const o = 4 * i;
    rotateRaw(q[o], q[o + 1], q[o + 2], q[o + 3], x, y, z, this.spin);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Diagnostics

  /** Calls `visit` for every constraint row with the state left by the latest step. The object is reused between calls. */
  visitRows(visit: (row: Readonly<RowInfo>) => void): void {
    const info: RowInfo = { kind: 'contact', index: 0, row: 0, bodyA: 0, bodyB: 0, error: 0, lambda: 0, k: 0 };
    for (let i = 0; i < this.contacts.count; i++) {
      const m = this.contacts.manifolds[i];
      info.index = i;
      info.bodyA = m.bodyA;
      info.bodyB = m.bodyB;
      for (let r = 0; r < 3 * m.count; r++) {
        const o = Math.floor(r / 3) * CONTACT_STRIDE;
        info.row = r;
        info.error = m.c[o + ERR + (r % 3)];
        info.lambda = m.c[o + LAMBDA + (r % 3)];
        info.k = m.c[o + (r % 3 === 0 ? KN : KT)];
        visit(info);
      }
    }
    info.kind = 'joint';
    this.joints.forEach((j, i) => {
      if (j.broken) return;
      info.index = i;
      info.bodyA = j.a;
      info.bodyB = j.b;
      if (j.locked) this.evalJoint(j); // sets `axes`
      for (let r = 0; r < JOINT_ROWS; r++) {
        if (!hasRow(j, r)) continue;
        info.row = r;
        info.error = j.locked && r < 3 ? alongAxis(r, j.basis, j.err) : j.err[r];
        info.lambda = j.locked && r < 3 ? alongAxis(r, j.basis, j.lambda) : j.lambda[r];
        info.k = j.k[r];
        visit(info);
      }
    });
    info.kind = 'spring';
    info.row = 0;
    this.springs.forEach((s, i) => {
      if (s.broken) return;
      info.index = i;
      info.bodyA = s.a;
      info.bodyB = s.b;
      info.error = s.err;
      info.lambda = s.lambda;
      info.k = s.k;
      visit(info);
    });
    info.kind = 'tet';
    this.tets.forEach((t, i) => {
      info.index = i;
      info.bodyA = t.v[0];
      info.bodyB = t.v[1];
      info.error = t.det - 1;
      info.lambda = t.k * (t.det - 1);
      info.k = t.k;
      visit(info);
    });
  }

  /** Largest and mean anchor distance over all joints, metres, measured at the current poses. */
  jointError(): { max: number; mean: number } {
    let max = 0;
    let sum = 0;
    let live = 0;
    for (const j of this.joints) {
      if (j.broken) continue;
      j.offset.fill(0);
      this.evalJoint(j);
      let e2 = 0;
      for (let r = 0; r < 3; r++) if (j.desc.linear[r]) e2 += this.rowC[r] ** 2;
      const e = Math.sqrt(e2);
      max = Math.max(max, e);
      sum += e;
      live++;
    }
    return { max, mean: live > 0 ? sum / live : 0 };
  }

  /** Deepest contact penetration in the latest step, metres, including the slop that is left on purpose. */
  maxPenetration(): number {
    let max = 0;
    for (let i = 0; i < this.contacts.count; i++) {
      const m = this.contacts.manifolds[i];
      for (let k = 0; k < m.count; k++) max = Math.max(max, m.c[k * CONTACT_STRIDE + ERR] + this.params.contactSlop);
    }
    return max;
  }

  /** Translational plus rotational kinetic energy, joules. */
  kineticEnergy(): number {
    const { mass, v, w, inertia } = this.bodies;
    let sum = 0;
    for (const i of this.order) {
      const o = 3 * i;
      this.toBody(i, w[o], w[o + 1], w[o + 2]);
      const [px, py, pz] = this.spin;
      sum += mass[i] * (v[o] ** 2 + v[o + 1] ** 2 + v[o + 2] ** 2);
      sum += inertia[o] * px * px + inertia[o + 1] * py * py + inertia[o + 2] * pz * pz;
    }
    return sum / 2;
  }

  /** Potential energy in the uniform gravity field, zero at the origin. */
  gravityEnergy(): number {
    const { mass, x, gravityScale } = this.bodies;
    const [gx, gy, gz] = this.params.gravity;
    let sum = 0;
    for (const i of this.order) sum -= mass[i] * gravityScale[i] * (gx * x[3 * i] + gy * x[3 * i + 1] + gz * x[3 * i + 2]);
    return sum;
  }

  linearMomentum(): Vec3 {
    const { mass, v } = this.bodies;
    const p: Vec3 = [0, 0, 0];
    for (const i of this.order) for (let k = 0; k < 3; k++) p[k] += mass[i] * v[3 * i + k];
    return p;
  }

  /** Angular momentum about the origin. */
  angularMomentum(): Vec3 {
    const { mass, x, v, w, inertia } = this.bodies;
    const L: Vec3 = [0, 0, 0];
    for (const i of this.order) {
      const o = 3 * i;
      this.toBody(i, w[o], w[o + 1], w[o + 2]);
      this.toWorld(i, inertia[o] * this.spin[0], inertia[o + 1] * this.spin[1], inertia[o + 2] * this.spin[2]);
      const m = mass[i];
      L[0] += this.spin[0] + m * (x[o + 1] * v[o + 2] - x[o + 2] * v[o + 1]);
      L[1] += this.spin[1] + m * (x[o + 2] * v[o] - x[o] * v[o + 2]);
      L[2] += this.spin[2] + m * (x[o] * v[o + 1] - x[o + 1] * v[o]);
    }
    return L;
  }
}

// Scratch for evalJoint: world joint frames and the columns of A's frame.
const frameA = new Float64Array(4);
const frameB = new Float64Array(4);
const axes = new Float64Array(9);

/** Orthonormal directions (n, t, n x t), as math.wgsl builds them. */
function loadBasis(nx: number, ny: number, nz: number, out: RealArray): void {
  const s = ny >= 0 ? 1 : -1;
  const a = -1 / (s + ny);
  const b = nx * nz * a;
  const tx = 1 + s * nx * nx * a;
  const ty = -s * nx;
  const tz = s * b;
  out[0] = nx;
  out[1] = ny;
  out[2] = nz;
  out[3] = tx;
  out[4] = ty;
  out[5] = tz;
  out[6] = ny * tz - nz * ty;
  out[7] = nz * tx - nx * tz;
  out[8] = nx * ty - ny * tx;
}

/** Component along axis r of A's frame (in `axes`) of a vector given by its components in `basis`. */
function alongAxis(r: number, basis: RealArray, v: RealArray): number {
  let sum = 0;
  for (let k = 0; k < 3; k++) sum += axes[3 * r + k] * (v[0] * basis[k] + v[1] * basis[3 + k] + v[2] * basis[6 + k]);
  return sum;
}

const samePair = (p: JointState, q: JointState): boolean => (p.a === q.a && p.b === q.b) || (p.a === q.b && p.b === q.a);

/** Material stiffness of a joint row; Infinity makes it a hard constraint. */
function rowStiffness(j: JointState, r: number): number {
  return r < 3 ? j.desc.linearStiffness : r < MOTOR_ROW ? j.desc.angularStiffness : Infinity;
}

function hasRow(j: JointState, r: number): boolean {
  const { desc, angular } = j;
  if (r < 3) return desc.linear[r] || (r === 0 && desc.sliderLimit !== undefined);
  if (angular.type === 'fixed') return r < MOTOR_ROW;
  if (angular.type === 'cone') return r < 6;
  if (angular.type === 'free') return false;
  return r === 3 ? angular.limit !== undefined : r === MOTOR_ROW ? angular.motor !== undefined : true;
}

/** Row value `value` must stay in [lo, hi]. Activates the nearer end. */
function pickSide(j: JointState, row: number, value: number, lo: number, hi: number): void {
  if (hi - lo < 1e-9) j.offset[row] = lo;
  else if (value > (lo + hi) / 2) {
    j.offset[row] = hi;
    j.lo[row] = 0;
  } else {
    j.offset[row] = lo;
    j.hi[row] = 0;
  }
}

/** out = q[at..at+4] * r */
function multiply(q: RealArray, at: number, r: Quat, out: Float64Array): void {
  const x = q[at];
  const y = q[at + 1];
  const z = q[at + 2];
  const w = q[at + 3];
  out[0] = w * r[0] + r[3] * x + y * r[2] - z * r[1];
  out[1] = w * r[1] + r[3] * y + z * r[0] - x * r[2];
  out[2] = w * r[2] + r[3] * z + x * r[1] - y * r[0];
  out[3] = w * r[3] - x * r[0] - y * r[1] - z * r[2];
}

/** out[at..] = normalize((x, y, z, w) * q[at..]) */
function premultiply(x: number, y: number, z: number, w: number, q: RealArray, at: number, out: RealArray): void {
  const qx = q[at];
  const qy = q[at + 1];
  const qz = q[at + 2];
  const qw = q[at + 3];
  const nx = w * qx + qw * x + y * qz - z * qy;
  const ny = w * qy + qw * y + z * qx - x * qz;
  const nz = w * qz + qw * z + x * qy - y * qx;
  const nw = w * qw - x * qx - y * qy - z * qz;
  const s = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
  out[at] = nx * s;
  out[at + 1] = ny * s;
  out[at + 2] = nz * s;
  out[at + 3] = nw * s;
}

/** Eq. 20, angular part: 2 vec(a b^-1) on the shorter arc. Returns |cos(angle / 2)|. */
function rotationBetween(a: RealArray, b: RealArray, at: number, out: Float64Array): number {
  const ax = a[at];
  const ay = a[at + 1];
  const az = a[at + 2];
  const aw = a[at + 3];
  const bx = b[at];
  const by = b[at + 1];
  const bz = b[at + 2];
  const bw = b[at + 3];
  const w = aw * bw + ax * bx + ay * by + az * bz;
  const s = w < 0 ? -2 : 2;
  out[0] = s * (ax * bw - aw * bx - ay * bz + az * by);
  out[1] = s * (ay * bw - aw * by - az * bx + ax * bz);
  out[2] = s * (az * bw - aw * bz - ax * by + ay * bx);
  return Math.abs(w);
}

function rotateRaw(qx: number, qy: number, qz: number, qw: number, x: number, y: number, z: number, out: Float64Array): void {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + qy * tz - qz * ty;
  out[1] = y + qw * ty + qz * tx - qx * tz;
  out[2] = z + qw * tz + qx * ty - qy * tx;
}

function rotateInto(q: RealArray, at: number, v: Vec3, out: Float64Array): void {
  rotateRaw(q[at], q[at + 1], q[at + 2], q[at + 3], v[0], v[1], v[2], out);
}

function makeTet(desc: TetDesc, scene: SceneDesc, precision: Precision): TetState | null {
  const at = (i: number): Vec3 => desc.rest?.[i] ?? scene.bodies[desc.bodies[i]].pos;
  const Dm = fromColumns(sub(at(1), at(0)), sub(at(2), at(0)), sub(at(3), at(0)));
  const det = determinant(Dm);
  if (Math.abs(det) < 1e-12) return null;
  // Rows of Dm^-1 are the gradients of vertices 1..3. A negative orientation flips the sign of det F consistently with
  // Dm^-1, so F is the identity at rest either way and the volume is |det| / 6.
  const inv = inverse(Dm);
  const g = realArray(precision, 12);
  for (let i = 0; i < 3; i++) {
    for (let k = 0; k < 3; k++) {
      g[3 * (i + 1) + k] = inv[3 * i + k];
      g[k] -= inv[3 * i + k];
    }
  }
  return { desc, v: desc.bodies, g, volume: Math.abs(det) / 6, scale: 0, k: 0, det: 1 };
}
