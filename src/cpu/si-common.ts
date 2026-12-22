// What the two dual baselines (sequential impulses in si.ts, XPBD in xpbd.ts) share: body state, contact generation, the
// constraint functions with their Jacobians, integration and diagnostics. Scene input and collision code are those of
// CpuWorld, so a difference between the methods on screen is a difference between their solvers.
//
// One row convention for every constraint, the one of Eq. 15 and CpuWorld. A row has a value C and a Jacobian
//
//     dC = lin . (dxA - dxB) + angA . dthetaA + angB . dthetaB
//
// and a positive multiplier p pushes C down: it changes A by -M^-1 J^T p. A contact has C > 0 when it penetrates, so its
// multiplier lives in [0, inf).

import type { LabSolver } from '../lab/types.ts';
import type { AngularMode, JointDesc, SceneDesc, SolverParams, SpringDesc, Vec3 } from '../scene/types.ts';
import { DEFAULT_PARAMS } from '../sim/defaults.ts';
import { Bodies, DYNAMIC, KINEMATIC, PARTICLE } from './bodies.ts';
import { C0, CONTACT_STRIDE, ContactSystem, ERR, LAMBDA, RA, RB, type Manifold } from './contacts.ts';
import { gyroscopicStep } from './gyro.ts';
import type { RealArray } from './linalg.ts';
import type { RowInfo } from './world.ts';

/**
 * Times the contacts of one manifold are swept before a dual solver moves on. The four corners of a face share three
 * degrees of freedom, and one Gauss-Seidel pass in a fixed order leaves a resting box turning; stacks then whirl and
 * fall. With this, a stack of ten boxes comes to rest in both baselines.
 */
export const MANIFOLD_SWEEPS = 3;

/** Up to three rows that are solved together. */
export class RowBlock {
  count = 0;
  readonly lin = new Float64Array(9);
  readonly angA = new Float64Array(9);
  readonly angB = new Float64Array(9);
  readonly c = new Float64Array(3);

  /** A row along the world direction n at arms rA (from A's centre) and rB (from B's). */
  setLinear(i: number, value: number, nx: number, ny: number, nz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number): void {
    const o = 3 * i;
    this.c[i] = value;
    this.lin[o] = nx;
    this.lin[o + 1] = ny;
    this.lin[o + 2] = nz;
    this.angA[o] = ay * nz - az * ny;
    this.angA[o + 1] = az * nx - ax * nz;
    this.angA[o + 2] = ax * ny - ay * nx;
    this.angB[o] = bz * ny - by * nz;
    this.angB[o + 1] = bx * nz - bz * nx;
    this.angB[o + 2] = by * nx - bx * ny;
  }

  /** A row that only turns: +n on A, -n on B. */
  setAngular(i: number, value: number, nx: number, ny: number, nz: number): void {
    const o = 3 * i;
    this.c[i] = value;
    this.lin.fill(0, o, o + 3);
    this.angA[o] = nx;
    this.angA[o + 1] = ny;
    this.angA[o + 2] = nz;
    this.angB[o] = -nx;
    this.angB[o + 1] = -ny;
    this.angB[o + 2] = -nz;
  }
}

/** Indices of the one-row blocks of a joint. */
export const SLIDER = 0;
/** Hinge limit or cone twist. */
export const TWIST = 1;
export const SWING = 2;
export const MOTOR = 3;
export const SCALAR_ROWS = 4;

export class DualJoint {
  readonly desc: JointDesc;
  readonly a: number;
  readonly b: number;
  readonly angular: AngularMode;
  broken = false;
  motorSpeed: number;
  /** Subtracted from each scalar row's geometric value: the active end of a limit, or the motor's travel. */
  readonly offset = new Float64Array(SCALAR_ROWS);
  /** Bounds of the scalar rows' forces, N or N m. */
  readonly lo = new Float64Array(SCALAR_ROWS);
  readonly hi = new Float64Array(SCALAR_ROWS);
  /** Hinge angle when the substep began. */
  angle0 = 0;
  /** Accumulated multipliers: the linear block, the angular block, the scalar rows. Their unit is the solver's business. */
  readonly linearP = new Float64Array(3);
  readonly angularP = new Float64Array(3);
  readonly scalarP = new Float64Array(SCALAR_ROWS);

  constructor(desc: JointDesc) {
    this.desc = desc;
    this.a = desc.bodyA;
    this.b = desc.bodyB;
    this.angular = desc.angular;
    this.motorSpeed = desc.angular.type === 'hinge' ? (desc.angular.motor?.speed ?? 0) : 0;
  }
}

/** The rows of one joint at the current poses. */
export class JointRows {
  /** One row per locked linear axis of A's frame. */
  readonly linear = new RowBlock();
  /** Fixed: three rows. Hinge: the two that keep the axes aligned. Otherwise empty. */
  readonly angular = new RowBlock();
  /** SLIDER, TWIST, SWING, MOTOR; count is 0 for the rows this joint does not have. */
  readonly scalar = [new RowBlock(), new RowBlock(), new RowBlock(), new RowBlock()] as const;
}

export interface DualSpring {
  readonly desc: SpringDesc;
  readonly a: number;
  readonly b: number;
  broken: boolean;
  /** Accumulated multiplier. */
  readonly p: Float64Array;
}

/**
 * Base of the dual solvers. Subclasses implement one substep; the force a multiplier stands for differs between them
 * (impulse / h for sequential impulses, position multiplier / h^2 for XPBD).
 */
export abstract class DualWorld implements LabSolver {
  readonly scene: SceneDesc;
  readonly params: SolverParams;
  readonly bodies: Bodies;
  readonly contacts: ContactSystem;
  time = 0;
  tick = 0;

  protected readonly joints: DualJoint[];
  protected readonly springs: DualSpring[];
  /** Bodies with mass, in index order: the order of every sweep, which favours convergence along authored chains. */
  protected readonly dynamic: Int32Array;
  /** World-space inverse inertia, row-major 3x3 per body; zero for anything that cannot turn. */
  protected readonly invInertia: Float64Array;
  private readonly spin = new Float64Array(3);
  private readonly rotation = new Float64Array(9);
  private readonly frameA = new Float64Array(4);
  private readonly frameB = new Float64Array(4);
  private readonly axes = new Float64Array(9);
  private readonly armA = new Float64Array(3);
  private readonly armB = new Float64Array(3);
  private angle = 0;
  private readonly scratchRows = new JointRows();
  /** Length of the spring evaluated last. */
  protected springLength = 0;

  constructor(scene: SceneDesc, params: Partial<SolverParams> = {}) {
    if (scene.tets.length > 0) throw new Error('the dual baselines do not simulate tetrahedra');
    this.scene = scene;
    this.params = { ...DEFAULT_PARAMS, ...scene.params, ...params };
    this.bodies = new Bodies(scene, 'f64');
    this.contacts = new ContactSystem(scene, this.bodies, 'f64');
    this.joints = scene.joints.map((j) => new DualJoint(j));
    this.springs = scene.springs.map((desc) => ({ desc, a: desc.bodyA, b: desc.bodyB, broken: false, p: new Float64Array(1) }));
    const n = this.bodies.count;
    const dynamic: number[] = [];
    this.invInertia = new Float64Array(9 * n);
    for (let i = 0; i < n; i++) {
      if (this.bodies.flags[i] & DYNAMIC) dynamic.push(i);
      this.refreshInertia(i);
    }
    this.dynamic = Int32Array.from(dynamic);
  }

  step(): void {
    const { dt, substeps } = this.params;
    for (let s = 0; s < substeps; s++) {
      this.substep(dt / substeps);
      this.breakOverloaded(dt / substeps);
    }
    this.time += dt;
    this.tick++;
  }

  protected abstract substep(h: number): void;

  /** Newtons (or newton metres) per unit of accumulated multiplier. */
  protected abstract forcePerMultiplier(h: number): number;

  /** The share of a joint's accumulated multiplier P that acts along the unit axis of row i. */
  protected abstract multiplierAlong(P: Float64Array, axes: Float64Array, i: number): number;

  setParams(patch: Partial<SolverParams>): void {
    Object.assign(this.params, patch);
  }

  /** Visits the rows of the latest step with CpuWorld's numbering. Forces are in N and N m, and there is no penalty k. */
  visitRows(visit: (row: Readonly<RowInfo>) => void): void {
    const force = this.forcePerMultiplier(this.params.dt / this.params.substeps);
    const info: RowInfo = { kind: 'contact', index: 0, row: 0, bodyA: 0, bodyB: 0, error: 0, lambda: 0, k: 0 };
    const emit = (row: number, error: number, multiplier: number): void => {
      info.row = row;
      info.error = error;
      info.lambda = force * multiplier;
      visit(info);
    };
    for (let i = 0; i < this.contacts.count; i++) {
      const m = this.contacts.manifolds[i];
      Object.assign(info, { index: i, bodyA: m.bodyA, bodyB: m.bodyB });
      for (let r = 0; r < 3 * m.count; r++) {
        const o = Math.floor(r / 3) * CONTACT_STRIDE;
        emit(r, r % 3 === 0 ? m.c[o + ERR] : 0, m.c[o + LAMBDA + (r % 3)]);
      }
    }

    info.kind = 'joint';
    const rows = this.scratchRows;
    this.joints.forEach((j, index) => {
      if (j.broken) return;
      this.evalJoint(j, rows);
      Object.assign(info, { index, bodyA: j.a, bodyB: j.b });
      const { linear, angular, scalar } = rows;
      for (let axis = 0, i = 0; axis < 3; axis++) {
        if (j.desc.linear[axis]) {
          emit(axis, linear.c[i], this.multiplierAlong(j.linearP, linear.lin, i));
          i++;
        }
      }
      // The value of a limit row is its distance to the limit, not an error, so only its force is reported.
      if (scalar[SLIDER].count > 0) emit(0, 0, j.scalarP[SLIDER]);
      for (let i = 0; i < angular.count; i++) emit(3 + i, angular.c[i], this.multiplierAlong(j.angularP, angular.angA, i));
      for (const r of [TWIST, SWING]) if (scalar[r].count > 0) emit(3 + angular.count + r - TWIST, 0, j.scalarP[r]);
      if (scalar[MOTOR].count > 0) emit(6, scalar[MOTOR].c[0], j.scalarP[MOTOR]);
    });

    info.kind = 'spring';
    this.springs.forEach((s, index) => {
      if (s.broken || !this.evalSpring(s, this.scratchRows.linear)) return;
      Object.assign(info, { index, bodyA: s.a, bodyB: s.b });
      emit(0, this.scratchRows.linear.c[0], s.p[0]);
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Start of a substep

  /** Collision detection at the current poses, which then become x^t. */
  protected beginSubstep(h: number): void {
    const p = this.params;
    this.contacts.update(h, Math.hypot(...p.gravity), p.contactSlop, p.frictionScale);
    this.bodies.xt.set(this.bodies.x);
    this.bodies.qt.set(this.bodies.q);
  }

  /** Gravity and free rotation: the velocities the bodies would have without constraints. */
  protected predictVelocities(h: number): void {
    const { v, w, q, inertia, gravityScale, flags } = this.bodies;
    const [gx, gy, gz] = this.params.gravity;
    const body = this.spin;
    for (const i of this.dynamic) {
      const o = 3 * i;
      const s = h * gravityScale[i];
      v[o] += s * gx;
      v[o + 1] += s * gy;
      v[o + 2] += s * gz;
      if (flags[i] & PARTICLE) continue;
      rotate(q, 4 * i, -1, w[o], w[o + 1], w[o + 2], body);
      // The implicit gyroscopic step that AVBD uses for its inertial target.
      gyroscopicStep(inertia[o], inertia[o + 1], inertia[o + 2], h, body);
      rotate(q, 4 * i, 1, body[0], body[1], body[2], body);
      w[o] = body[0];
      w[o + 1] = body[1];
      w[o + 2] = body[2];
    }
  }

  /** Advances the pose of body i by h with the given velocities, through the exponential map. */
  protected integrate(i: number, h: number, vx: number, vy: number, vz: number, wx: number, wy: number, wz: number): void {
    const { x, q, flags } = this.bodies;
    const o = 3 * i;
    x[o] += h * vx;
    x[o + 1] += h * vy;
    x[o + 2] += h * vz;
    if (flags[i] & PARTICLE) return;
    const speed = Math.sqrt(wx * wx + wy * wy + wz * wz);
    if (speed === 0) return;
    const half = 0.5 * speed * h;
    const s = Math.sin(half) / speed;
    premultiply(q, 4 * i, wx * s, wy * s, wz * s, Math.cos(half));
    this.refreshInertia(i);
  }

  /** Kinematic bodies follow their velocity. */
  protected advanceKinematic(h: number): void {
    const { v, w, flags, count } = this.bodies;
    for (let i = 0; i < count; i++) {
      if (!(flags[i] & KINEMATIC)) continue;
      const o = 3 * i;
      this.integrate(i, h, v[o], v[o + 1], v[o + 2], w[o], w[o + 1], w[o + 2]);
    }
  }

  protected damp(h: number): void {
    const { v, w } = this.bodies;
    const lin = 1 / (1 + this.params.linearDamping * h);
    const ang = 1 / (1 + this.params.angularDamping * h);
    for (const i of this.dynamic) {
      for (let k = 3 * i; k < 3 * i + 3; k++) {
        v[k] *= lin;
        w[k] *= ang;
      }
    }
  }

  private refreshInertia(i: number): void {
    const { q, inertia } = this.bodies;
    const o = 3 * i;
    if (inertia[o] === 0) return;
    const at = 4 * i;
    const x = q[at];
    const y = q[at + 1];
    const z = q[at + 2];
    const w = q[at + 3];
    // The columns of R are the principal axes in world coordinates.
    const r = this.rotation;
    r[0] = 1 - 2 * (y * y + z * z);
    r[1] = 2 * (x * y - w * z);
    r[2] = 2 * (x * z + w * y);
    r[3] = 2 * (x * y + w * z);
    r[4] = 1 - 2 * (x * x + z * z);
    r[5] = 2 * (y * z - w * x);
    r[6] = 2 * (x * z - w * y);
    r[7] = 2 * (y * z + w * x);
    r[8] = 1 - 2 * (x * x + y * y);
    const out = this.invInertia;
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        out[9 * i + 3 * row + col] =
          (r[3 * row] * r[3 * col]) / inertia[o] +
          (r[3 * row + 1] * r[3 * col + 1]) / inertia[o + 1] +
          (r[3 * row + 2] * r[3 * col + 2]) / inertia[o + 2];
      }
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Linear algebra of rows

  /** K = J M^-1 J^T of a block, row-major 3x3 with block.count rows in use. */
  protected effectiveMass(block: RowBlock, a: number, b: number, K: Float64Array): void {
    const { lin, angA, angB, count } = block;
    const m = this.bodies.invMass[a] + this.bodies.invMass[b];
    const I = this.invInertia;
    for (let i = 0; i < count; i++) {
      for (let j = i; j < count; j++) {
        const k =
          m * (lin[3 * i] * lin[3 * j] + lin[3 * i + 1] * lin[3 * j + 1] + lin[3 * i + 2] * lin[3 * j + 2]) +
          sandwich(angA, 3 * i, I, 9 * a, angA, 3 * j) +
          sandwich(angB, 3 * i, I, 9 * b, angB, 3 * j);
        K[3 * i + j] = k;
        K[3 * j + i] = k;
      }
    }
  }

  /** J_i v for the velocities (or pseudo velocities) v and w. */
  protected rowSpeed(block: RowBlock, i: number, a: number, b: number, v: RealArray, w: RealArray): number {
    const { lin, angA, angB } = block;
    const o = 3 * i;
    const p = 3 * a;
    const r = 3 * b;
    return (
      lin[o] * (v[p] - v[r]) + lin[o + 1] * (v[p + 1] - v[r + 1]) + lin[o + 2] * (v[p + 2] - v[r + 2]) +
      angA[o] * w[p] + angA[o + 1] * w[p + 1] + angA[o + 2] * w[p + 2] +
      angB[o] * w[r] + angB[o + 1] * w[r + 1] + angB[o + 2] * w[r + 2]
    );
  }

  /** Applies the impulse P on row i to the velocities (or pseudo velocities) v and w: -M^-1 J_i^T P. */
  protected push(block: RowBlock, i: number, P: number, a: number, b: number, v: RealArray, w: RealArray): void {
    if (P === 0) return;
    const { lin, angA, angB } = block;
    const { invMass } = this.bodies;
    const I = this.invInertia;
    const o = 3 * i;
    for (let k = 0; k < 3; k++) {
      v[3 * a + k] -= invMass[a] * lin[o + k] * P;
      v[3 * b + k] += invMass[b] * lin[o + k] * P;
      w[3 * a + k] -= (I[9 * a + 3 * k] * angA[o] + I[9 * a + 3 * k + 1] * angA[o + 1] + I[9 * a + 3 * k + 2] * angA[o + 2]) * P;
      w[3 * b + k] -= (I[9 * b + 3 * k] * angB[o] + I[9 * b + 3 * k + 1] * angB[o + 1] + I[9 * b + 3 * k + 2] * angB[o + 2]) * P;
    }
  }

  /** The position-level counterpart of push: moves and turns both bodies by -M^-1 J_i^T P. */
  protected move(block: RowBlock, i: number, P: number, a: number, b: number): void {
    if (P === 0) return;
    const { lin, angA, angB } = block;
    const o = 3 * i;
    this.moveBody(a, -P, lin[o], lin[o + 1], lin[o + 2], -P, angA[o], angA[o + 1], angA[o + 2]);
    this.moveBody(b, P, lin[o], lin[o + 1], lin[o + 2], -P, angB[o], angB[o + 1], angB[o + 2]);
  }

  private moveBody(i: number, sl: number, nx: number, ny: number, nz: number, sa: number, ax: number, ay: number, az: number): void {
    const { x, q, invMass, inertia } = this.bodies;
    const o = 3 * i;
    const m = sl * invMass[i];
    x[o] += m * nx;
    x[o + 1] += m * ny;
    x[o + 2] += m * nz;
    if (inertia[o] === 0 || (ax === 0 && ay === 0 && az === 0)) return;
    const I = this.invInertia;
    const n = 9 * i;
    const tx = 0.5 * sa * (I[n] * ax + I[n + 1] * ay + I[n + 2] * az);
    const ty = 0.5 * sa * (I[n + 3] * ax + I[n + 4] * ay + I[n + 5] * az);
    const tz = 0.5 * sa * (I[n + 6] * ax + I[n + 7] * ay + I[n + 8] * az);
    // Eq. 21: q <- normalize(q + 1/2 (dtheta, 0) q).
    premultiply(q, 4 * i, tx, ty, tz, 1);
    this.refreshInertia(i);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Constraint functions

  /** Picks the active end of every limit from the poses at x^t and sets the force bounds of the scalar rows. */
  protected prepareJoint(j: DualJoint, h: number): void {
    j.offset.fill(0);
    j.lo.fill(-Infinity);
    j.hi.fill(Infinity);
    const rows = this.scratchRows;
    this.evalJoint(j, rows);
    j.angle0 = this.angle;
    const slider = j.desc.sliderLimit;
    // Travel is the position of B along A's x axis, the negative of the row value.
    if (rows.scalar[SLIDER].count && slider) pickSide(j, SLIDER, rows.scalar[SLIDER].c[0], -slider[1], -slider[0]);
    const mode = j.angular;
    if (mode.type === 'hinge') {
      if (mode.limit) pickSide(j, TWIST, rows.scalar[TWIST].c[0], mode.limit[0], mode.limit[1]);
      if (mode.motor) {
        j.offset[MOTOR] = j.motorSpeed * h;
        j.lo[MOTOR] = -mode.motor.maxTorque;
        j.hi[MOTOR] = mode.motor.maxTorque;
      }
    } else if (mode.type === 'cone') {
      pickSide(j, TWIST, rows.scalar[TWIST].c[0], mode.twist[0], mode.twist[1]);
      j.offset[SWING] = mode.swing;
      j.lo[SWING] = 0;
    }
  }

  /** C and J of every row of a joint at the current poses. */
  protected evalJoint(j: DualJoint, out: JointRows): void {
    const { x, q } = this.bodies;
    const { desc, angular, a, b } = j;
    const { frameA, frameB, axes, armA: rA, armB: rB } = this;
    const { linear, scalar } = out;
    for (const s of scalar) s.count = 0;
    out.angular.count = 0;
    linear.count = 0;

    rotate(q, 4 * a, 1, desc.anchorA[0], desc.anchorA[1], desc.anchorA[2], rA);
    rotate(q, 4 * b, 1, desc.anchorB[0], desc.anchorB[1], desc.anchorB[2], rB);
    const dx = x[3 * a] - x[3 * b] + rA[0] - rB[0];
    const dy = x[3 * a + 1] - x[3 * b + 1] + rA[1] - rB[1];
    const dz = x[3 * a + 2] - x[3 * b + 2] + rA[2] - rB[2];
    multiply(q, 4 * a, desc.frameA, frameA);
    basis(frameA, axes);
    for (let r = 0; r < 3; r++) {
      const slides = r === 0 && !desc.linear[0] && desc.sliderLimit !== undefined;
      if (!desc.linear[r] && !slides) continue;
      const block = slides ? scalar[SLIDER] : linear;
      const i = slides ? 0 : linear.count;
      const nx = axes[3 * r];
      const ny = axes[3 * r + 1];
      const nz = axes[3 * r + 2];
      // The axes turn with A, which moves the point of action on A by -d.
      block.setLinear(i, nx * dx + ny * dy + nz * dz - (slides ? j.offset[SLIDER] : 0), nx, ny, nz, rA[0] - dx, rA[1] - dy, rA[2] - dz, rB[0], rB[1], rB[2]);
      block.count = i + 1;
    }
    if (angular.type === 'free') return;

    multiply(q, 4 * b, desc.frameB, frameB);
    const [ax, ay, az, aw] = frameA;
    const [bx, by, bz, bw] = frameB;
    if (angular.type === 'fixed') {
      // Rotation vector of F_A F_B^-1: how far A has turned beyond B.
      let vx = bw * ax - aw * bx - ay * bz + az * by;
      let vy = bw * ay - aw * by - az * bx + ax * bz;
      let vz = bw * az - aw * bz - ax * by + ay * bx;
      let c = aw * bw + ax * bx + ay * by + az * bz;
      if (c < 0) {
        vx = -vx;
        vy = -vy;
        vz = -vz;
        c = -c;
      }
      const s = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const scale = s > 1e-9 ? (2 * Math.atan2(s, c)) / s : 2;
      for (let r = 0; r < 3; r++) {
        const nx = axes[3 * r];
        const ny = axes[3 * r + 1];
        const nz = axes[3 * r + 2];
        out.angular.setAngular(r, scale * (nx * vx + ny * vy + nz * vz), nx, ny, nz);
      }
      out.angular.count = 3;
      return;
    }

    // B's hinge axis, and xA x xB.
    const hx = 1 - 2 * (by * by + bz * bz);
    const hy = 2 * (bx * by + bw * bz);
    const hz = 2 * (bx * bz - bw * by);
    const cx = axes[1] * hz - axes[2] * hy;
    const cy = axes[2] * hx - axes[0] * hz;
    const cz = axes[0] * hy - axes[1] * hx;
    const sine = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const cosine = axes[0] * hx + axes[1] * hy + axes[2] * hz;
    const swing = Math.atan2(sine, cosine);
    // Twist of B relative to A, wrapped about the middle of its range.
    const relX = aw * bx - ax * bw - ay * bz + az * by;
    const relW = aw * bw + ax * bx + ay * by + az * bz;
    let angle = 2 * Math.atan2(relX, relW);
    const range = angular.type === 'cone' ? angular.twist : angular.limit;
    const middle = range ? (range[0] + range[1]) / 2 : 0;
    angle -= 2 * Math.PI * Math.round((angle - middle) / (2 * Math.PI));
    this.angle = angle;
    // Gradient of the twist angle: (xA + xB) / (1 + xA . xB).
    const t = 1 / Math.max(0.05, 1 + cosine);
    const tx = (axes[0] + hx) * t;
    const ty = (axes[1] + hy) * t;
    const tz = (axes[2] + hz) * t;

    if (angular.type === 'hinge') {
      const scale = sine > 1e-9 ? swing / sine : 1;
      for (let r = 1; r < 3; r++) {
        const nx = axes[3 * r];
        const ny = axes[3 * r + 1];
        const nz = axes[3 * r + 2];
        out.angular.setAngular(r - 1, -scale * (nx * cx + ny * cy + nz * cz), nx, ny, nz);
      }
      out.angular.count = 2;
      if (angular.limit) {
        scalar[TWIST].setAngular(0, angle - j.offset[TWIST], -tx, -ty, -tz);
        scalar[TWIST].count = 1;
      }
      if (angular.motor) {
        const travel = angle - j.angle0;
        scalar[MOTOR].setAngular(0, travel - 2 * Math.PI * Math.round(travel / (2 * Math.PI)) - j.offset[MOTOR], -tx, -ty, -tz);
        scalar[MOTOR].count = 1;
      }
      return;
    }
    scalar[TWIST].setAngular(0, angle - j.offset[TWIST], -tx, -ty, -tz);
    scalar[TWIST].count = 1;
    // With aligned axes the swing direction is undefined, but then the cone is far from its limit.
    if (sine > 1e-9) {
      scalar[SWING].setAngular(0, swing - j.offset[SWING], -cx / sine, -cy / sine, -cz / sine);
      scalar[SWING].count = 1;
    }
  }

  /** Writes the row of a spring at the current poses, C = |d| - rest. Returns false when its direction is undefined. */
  protected evalSpring(s: DualSpring, out: RowBlock): boolean {
    const { x, q } = this.bodies;
    const { armA: rA, armB: rB } = this;
    const { desc, a, b } = s;
    rotate(q, 4 * a, 1, desc.anchorA[0], desc.anchorA[1], desc.anchorA[2], rA);
    rotate(q, 4 * b, 1, desc.anchorB[0], desc.anchorB[1], desc.anchorB[2], rB);
    const dx = x[3 * a] - x[3 * b] + rA[0] - rB[0];
    const dy = x[3 * a + 1] - x[3 * b + 1] + rA[1] - rB[1];
    const dz = x[3 * a + 2] - x[3 * b + 2] + rA[2] - rB[2];
    const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
    this.springLength = length;
    if (length < 1e-9) return false;
    out.setLinear(0, length - desc.rest, dx / length, dy / length, dz / length, rA[0], rA[1], rA[2], rB[0], rB[1], rB[2]);
    out.count = 1;
    return true;
  }

  /** Current world arms of contact k of a manifold: the arms found at x^t, turned with their bodies. */
  protected contactArms(m: Manifold, k: number, rA: Float64Array, rB: Float64Array): void {
    const o = k * CONTACT_STRIDE;
    this.turnedArm(m.bodyA, m.c, o + RA, rA);
    this.turnedArm(m.bodyB, m.c, o + RB, rB);
  }

  private turnedArm(i: number, c: RealArray, at: number, out: Float64Array): void {
    const { q, qt } = this.bodies;
    // R(q) R(q^t)^T applied to the arm.
    rotate(qt, 4 * i, -1, c[at], c[at + 1], c[at + 2], out);
    rotate(q, 4 * i, 1, out[0], out[1], out[2], out);
  }

  /**
   * Penetration beyond the slop at the current poses, given the arms from contactArms: C = n . (pA - pB) - slop, written
   * as the value at x^t plus the motion of the two points, so that no large positions are subtracted.
   */
  protected separation(m: Manifold, k: number, rA: Float64Array, rB: Float64Array): number {
    const o = k * CONTACT_STRIDE;
    const e = m.basis;
    let c = m.c[o + C0];
    for (let d = 0; d < 3; d++) c += e[d] * this.pointMotion(m, o, d, rA, rB);
    return c;
  }

  /** World component d of how far the two contact points have moved against each other since x^t. */
  protected pointMotion(m: Manifold, o: number, d: number, rA: Float64Array, rB: Float64Array): number {
    const { x, xt } = this.bodies;
    const a = 3 * m.bodyA + d;
    const b = 3 * m.bodyB + d;
    return x[a] - xt[a] + rA[d] - m.c[o + RA + d] - (x[b] - xt[b] + rB[d] - m.c[o + RB + d]);
  }

  /** Records the penetration left after a substep, for maxPenetration(). */
  protected recordPenetration(): void {
    const rA = this.armA;
    const rB = this.armB;
    for (let i = 0; i < this.contacts.count; i++) {
      const m = this.contacts.manifolds[i];
      for (let k = 0; k < m.count; k++) {
        this.contactArms(m, k, rA, rB);
        m.c[k * CONTACT_STRIDE + ERR] = this.separation(m, k, rA, rB);
      }
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Breaking

  private breakOverloaded(h: number): void {
    const perUnit = this.forcePerMultiplier(h);
    for (const j of this.joints) {
      if (j.broken) continue;
      const force = perUnit * Math.hypot(j.linearP[0], j.linearP[1], j.linearP[2], j.scalarP[SLIDER]);
      const torque = perUnit * Math.hypot(j.angularP[0], j.angularP[1], j.angularP[2], j.scalarP[TWIST], j.scalarP[SWING]);
      if (force <= j.desc.breakForce && torque <= j.desc.breakTorque) continue;
      j.broken = true;
      const held = this.joints.some((o) => !o.broken && !o.desc.collide && ((o.a === j.a && o.b === j.b) || (o.a === j.b && o.b === j.a)));
      if (!j.desc.collide && !held) this.contacts.allowPair(j.a, j.b);
    }
    for (const s of this.springs) if (!s.broken && perUnit * Math.abs(s.p[0]) > s.desc.breakForce) s.broken = true;
  }

  isJointBroken(joint: number): boolean {
    return this.joints[joint].broken;
  }

  isSpringBroken(spring: number): boolean {
    return this.springs[spring].broken;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Diagnostics, with the definitions of CpuWorld

  jointError(): { max: number; mean: number } {
    const rows = this.scratchRows;
    let max = 0;
    let sum = 0;
    let live = 0;
    for (const j of this.joints) {
      if (j.broken) continue;
      this.evalJoint(j, rows);
      let e2 = 0;
      for (let r = 0; r < rows.linear.count; r++) e2 += rows.linear.c[r] ** 2;
      const e = Math.sqrt(e2);
      max = Math.max(max, e);
      sum += e;
      live++;
    }
    return { max, mean: live > 0 ? sum / live : 0 };
  }

  maxPenetration(): number {
    let max = 0;
    for (let i = 0; i < this.contacts.count; i++) {
      const m = this.contacts.manifolds[i];
      for (let k = 0; k < m.count; k++) max = Math.max(max, m.c[k * CONTACT_STRIDE + ERR] + this.params.contactSlop);
    }
    return max;
  }

  kineticEnergy(): number {
    const { mass, v, w, q, inertia } = this.bodies;
    let sum = 0;
    for (const i of this.dynamic) {
      const o = 3 * i;
      rotate(q, 4 * i, -1, w[o], w[o + 1], w[o + 2], this.spin);
      const [px, py, pz] = this.spin;
      sum += mass[i] * (v[o] ** 2 + v[o + 1] ** 2 + v[o + 2] ** 2);
      sum += inertia[o] * px * px + inertia[o + 1] * py * py + inertia[o + 2] * pz * pz;
    }
    return sum / 2;
  }

  gravityEnergy(): number {
    const { mass, x, gravityScale } = this.bodies;
    const [gx, gy, gz] = this.params.gravity;
    let sum = 0;
    for (const i of this.dynamic) sum -= mass[i] * gravityScale[i] * (gx * x[3 * i] + gy * x[3 * i + 1] + gz * x[3 * i + 2]);
    return sum;
  }

  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void {
    this.bodies.v.set(linVel, 3 * body);
    if (angVel) this.bodies.w.set(angVel, 3 * body);
  }
}

/** Row value `value` of a two-sided limit must stay in [lo, hi]. Activates the nearer end. */
function pickSide(j: DualJoint, row: number, value: number, lo: number, hi: number): void {
  if (hi - lo < 1e-9) j.offset[row] = lo;
  else if (value > (lo + hi) / 2) {
    j.offset[row] = hi;
    j.lo[row] = 0;
  } else {
    j.offset[row] = lo;
    j.hi[row] = 0;
  }
}

/** a . M b for 3-vectors inside flat arrays. */
function sandwich(a: Float64Array, i: number, M: Float64Array, m: number, b: Float64Array, j: number): number {
  const x = b[j];
  const y = b[j + 1];
  const z = b[j + 2];
  return (
    a[i] * (M[m] * x + M[m + 1] * y + M[m + 2] * z) +
    a[i + 1] * (M[m + 3] * x + M[m + 4] * y + M[m + 5] * z) +
    a[i + 2] * (M[m + 6] * x + M[m + 7] * y + M[m + 8] * z)
  );
}

/** Rotates (x, y, z) by the quaternion at q[at] (sign = 1) or by its inverse (sign = -1). */
export function rotate(q: RealArray, at: number, sign: 1 | -1, x: number, y: number, z: number, out: Float64Array): void {
  const qx = sign * q[at];
  const qy = sign * q[at + 1];
  const qz = sign * q[at + 2];
  const qw = q[at + 3];
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + qy * tz - qz * ty;
  out[1] = y + qw * ty + qz * tx - qx * tz;
  out[2] = z + qw * tz + qx * ty - qy * tx;
}

/** q[at] <- normalize(r q[at]) */
function premultiply(q: RealArray, at: number, rx: number, ry: number, rz: number, rw: number): void {
  const x = q[at];
  const y = q[at + 1];
  const z = q[at + 2];
  const w = q[at + 3];
  const nx = rw * x + w * rx + ry * z - rz * y;
  const ny = rw * y + w * ry + rz * x - rx * z;
  const nz = rw * z + w * rz + rx * y - ry * x;
  const nw = rw * w - rx * x - ry * y - rz * z;
  const s = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
  q[at] = nx * s;
  q[at + 1] = ny * s;
  q[at + 2] = nz * s;
  q[at + 3] = nw * s;
}

/** out = q[at] r */
function multiply(q: RealArray, at: number, r: readonly number[], out: Float64Array): void {
  const x = q[at];
  const y = q[at + 1];
  const z = q[at + 2];
  const w = q[at + 3];
  out[0] = w * r[0] + r[3] * x + y * r[2] - z * r[1];
  out[1] = w * r[1] + r[3] * y + z * r[0] - x * r[2];
  out[2] = w * r[2] + r[3] * z + x * r[1] - y * r[0];
  out[3] = w * r[3] - x * r[0] - y * r[1] - z * r[2];
}

/** The three world axes of a frame quaternion, one per triple. */
function basis(f: Float64Array, out: Float64Array): void {
  const [x, y, z, w] = f;
  out[0] = 1 - 2 * (y * y + z * z);
  out[1] = 2 * (x * y + w * z);
  out[2] = 2 * (x * z - w * y);
  out[3] = 2 * (x * y - w * z);
  out[4] = 1 - 2 * (x * x + z * z);
  out[5] = 2 * (y * z + w * x);
  out[6] = 2 * (x * z + w * y);
  out[7] = 2 * (y * z - w * x);
  out[8] = 1 - 2 * (x * x + y * y);
}
