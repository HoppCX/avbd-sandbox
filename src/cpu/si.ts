// Sequential impulses (Catto, "Fast and Simple Physics using Sequential Impulses", GDC 2006): projected Gauss-Seidel on
// velocities, with
//   - accumulated, clamped multipliers that warm start the next step,
//   - a friction cone on the two tangent rows together, static coefficient until a contact slid in the previous step,
//   - a separate position pass: after the velocities have moved the bodies, nonlinear Gauss-Seidel recomputes each
//     constraint at the current poses and moves them apart or together. Like a split impulse it leaves velocities alone,
//     so correcting errors adds no kinetic energy; unlike one it follows the constraints as the bodies turn, which long
//     swinging chains need (Box2D does the same),
//   - point-to-point and weld joints solved as 3x3 blocks,
//   - springs as soft constraints, which are implicit and stable at any stiffness (Catto, GDC 2011).
// params.iterations is the number of sweeps of each pass, params.substeps divides the step.

import { CONTACT_STRIDE, LAMBDA, STICK, type Manifold } from './contacts.ts';
import { DualWorld, JointRows, MANIFOLD_SWEEPS, MOTOR, RowBlock, SCALAR_ROWS, SLIDER, SWING, TWIST, type DualJoint, type DualSpring } from './si-common.ts';
import type { RealArray } from './linalg.ts';

/** Share of a constraint's position error that one visit of the position pass removes. */
const BAUMGARTE = 0.2;
/** Largest error one visit tries to remove, metres or radians. */
const MAX_CORRECTION = 0.2;
/** The position pass stops once no constraint is off by more than this, metres or radians. */
const POSITION_TOLERANCE = 1e-4;

/** One block of rows, prepared for a substep. */
class Constraint {
  readonly block = new RowBlock();
  a = 0;
  b = 0;
  /** Inverse of J M^-1 J^T + gamma. */
  readonly inverse = new Float64Array(9);
  /** Target of the velocity sweep, J v + bias - gamma p = 0, with p positive when it pushes C down. */
  readonly bias = new Float64Array(3);
  gamma = 0;
  /** Bounds of the impulse of a one-row block. */
  lo = -Infinity;
  hi = Infinity;
  /** The accumulated impulses live in store[at ...], which outlives the substep. */
  store: RealArray = new Float64Array(0);
  at = 0;
  /** Friction blocks only: the manifold and contact, for the cone radius and the stick flag. */
  friction: Manifold | null = null;
  contact = 0;
}

export class SiWorld extends DualWorld {
  private readonly list: Constraint[] = [];
  private used = 0;
  /** End of each manifold's run in the list; the joint and spring blocks come before the first. */
  private readonly manifoldEnds: number[] = [];
  private readonly rows = new JointRows();
  private readonly springRow = new RowBlock();
  private readonly K = new Float64Array(9);
  private readonly rhs = new Float64Array(3);
  private readonly dp = new Float64Array(3);
  private readonly armsA = new Float64Array(3);
  private readonly armsB = new Float64Array(3);
  private readonly inverse = new Float64Array(9);
  private readonly error = new Float64Array(3);
  private previousH = 0;

  protected forcePerMultiplier(h: number): number {
    return 1 / h;
  }

  /** Impulses are kept per row. */
  protected multiplierAlong(P: Float64Array, _axes: Float64Array, i: number): number {
    return P[i];
  }

  protected substep(h: number): void {
    const { iterations } = this.params;
    this.beginSubstep(h);
    this.predictVelocities(h);
    this.prepare(h);
    for (let n = 0; n < iterations; n++) this.sweepVelocities();
    this.decideStick();
    this.finish(h);
    this.recordPenetration();
    this.previousH = h;
  }

  private finish(h: number): void {
    const { v, w } = this.bodies;
    this.advanceKinematic(h);
    for (const i of this.dynamic) {
      const o = 3 * i;
      this.integrate(i, h, v[o], v[o + 1], v[o + 2], w[o], w[o + 1], w[o + 2]);
    }
    this.correctPositions();
    this.damp(h);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Preparation

  private next(a: number, b: number, store: RealArray, at: number): Constraint {
    let c = this.list[this.used];
    if (c === undefined) this.list.push((c = new Constraint()));
    this.used++;
    c.a = a;
    c.b = b;
    c.store = store;
    c.at = at;
    c.gamma = 0;
    c.lo = -Infinity;
    c.hi = Infinity;
    c.friction = null;
    c.bias.fill(0);
    return c;
  }

  /** Inverts the effective mass of a filled block and applies the warm-start impulse. */
  private seal(c: Constraint, scale: number): void {
    const { K } = this;
    const n = c.block.count;
    this.effectiveMass(c.block, c.a, c.b, K);
    for (let i = 0; i < n; i++) K[4 * i] += c.gamma;
    if (c.friction) {
      // One mass for both tangent rows, so that a clamped impulse opposes the slip. A 2x2 solve would tilt it towards the
      // easier direction, and the sideways parts of a box's corners cancel: friction comes out several percent weak.
      c.inverse.fill(0);
      if (K[0] + K[4] > 0) c.inverse[0] = c.inverse[4] = 2 / (K[0] + K[4]);
    } else invertSymmetric(K, n, c.inverse);
    const { v, w } = this.bodies;
    for (let i = 0; i < n; i++) {
      c.store[c.at + i] *= scale;
      this.push(c.block, i, c.store[c.at + i], c.a, c.b, v, w);
    }
  }

  /** A hard limit that is not yet reached may be approached at up to C / h, so that it is hit exactly. */
  private aim(c: Constraint, i: number, h: number): void {
    const C = c.block.c[i];
    c.bias[i] = (c.lo === 0 ? Math.min(C, 0) : c.hi === 0 ? Math.max(C, 0) : 0) / h;
  }

  /** A row of finite stiffness k and damping d as a soft constraint: gamma = 1 / (h (d + h k)), bias = k C / (d + h k). */
  private soften(c: Constraint, k: number, damping: number, h: number): void {
    const s = damping + h * k;
    c.gamma = 1 / (h * s);
    for (let i = 0; i < c.block.count; i++) c.bias[i] = (k * c.block.c[i]) / s;
  }

  private prepare(h: number): void {
    this.used = 0;
    // Stored impulses belong to the previous substep length.
    const scale = this.previousH > 0 ? h / this.previousH : 1;
    for (const j of this.joints) if (!j.broken) this.prepareJointConstraints(j, h, scale);
    for (const s of this.springs) if (!s.broken) this.prepareSpring(s, h, scale);
    this.manifoldEnds.length = 0;
    this.manifoldEnds.push(this.used);
    for (let i = 0; i < this.contacts.count; i++) {
      this.prepareManifold(this.contacts.manifolds[i], h, scale);
      this.manifoldEnds.push(this.used);
    }
  }

  private prepareJointConstraints(j: DualJoint, h: number, scale: number): void {
    const { rows } = this;
    this.prepareJoint(j, h);
    this.evalJoint(j, rows);
    const { linearStiffness, angularStiffness } = j.desc;
    this.prepareVector(j, rows.linear, j.linearP, linearStiffness, h, scale);
    this.prepareVector(j, rows.angular, j.angularP, angularStiffness, h, scale);
    for (let r = 0; r < SCALAR_ROWS; r++) {
      const source = rows.scalar[r];
      if (source.count === 0) {
        j.scalarP[r] = 0;
        continue;
      }
      const c = this.next(j.a, j.b, j.scalarP, r);
      copyBlock(source, c.block);
      c.lo = j.lo[r] * h;
      c.hi = j.hi[r] * h;
      // An impulse of the other limit end must not be carried over.
      j.scalarP[r] = Math.max(c.lo, Math.min(c.hi, j.scalarP[r]));
      const stiffness = r === SLIDER ? linearStiffness : angularStiffness;
      if (r === MOTOR) {
        // C = -speed h at x^t, so the velocity target is the motor speed.
        c.bias[0] = c.block.c[0] / h;
      } else if (stiffness === Infinity) this.aim(c, 0, h);
      else this.soften(c, stiffness, 0, h);
      this.seal(c, scale);
    }
  }

  /** The linear or angular block of a joint: equalities, solved together. */
  private prepareVector(j: DualJoint, source: RowBlock, store: Float64Array, stiffness: number, h: number, scale: number): void {
    if (source.count === 0) return;
    const c = this.next(j.a, j.b, store, 0);
    copyBlock(source, c.block);
    if (stiffness === Infinity) for (let i = 0; i < source.count; i++) this.aim(c, i, h);
    else this.soften(c, stiffness, 0, h);
    this.seal(c, scale);
  }

  private prepareSpring(s: DualSpring, h: number, scale: number): void {
    if (!this.evalSpring(s, this.springRow)) return;
    const { mode, stiffness, damping } = s.desc;
    const c = this.next(s.a, s.b, s.p, 0);
    copyBlock(this.springRow, c.block);
    if (mode === 'rope') c.lo = 0;
    if (mode === 'spring') this.soften(c, stiffness, damping, h);
    else this.aim(c, 0, h);
    this.seal(c, scale);
  }

  private prepareManifold(m: Manifold, h: number, scale: number): void {
    const e = m.basis;
    for (let k = 0; k < m.count; k++) {
      const o = k * CONTACT_STRIDE;
      // At x^t the arms are the ones collision detection found.
      const rA = this.armsA;
      const rB = this.armsB;
      this.contactArms(m, k, rA, rB);
      const C = this.separation(m, k, rA, rB);
      // One point of application for both bodies (Box2D, Bullet do the same): the two surface points differ by the depth,
      // and an impulse applied at different points would be a couple that creates angular momentum.
      this.shareArms(m, rA, rB);

      const friction = this.next(m.bodyA, m.bodyB, m.c, o + LAMBDA + 1);
      friction.friction = m;
      friction.contact = k;
      for (let i = 0; i < 2; i++) friction.block.setLinear(i, 0, e[3 * i + 3], e[3 * i + 4], e[3 * i + 5], rA[0], rA[1], rA[2], rB[0], rB[1], rB[2]);
      friction.block.count = 2;
      this.seal(friction, scale);

      const normal = this.next(m.bodyA, m.bodyB, m.c, o + LAMBDA);
      normal.block.setLinear(0, C, e[0], e[1], e[2], rA[0], rA[1], rA[2], rB[0], rB[1], rB[2]);
      normal.block.count = 1;
      normal.lo = 0;
      this.aim(normal, 0, h);
      this.seal(normal, scale);
    }
  }

  /** Moves both arms to the midpoint of the two contact points. */
  private shareArms(m: Manifold, rA: Float64Array, rB: Float64Array): void {
    const { x } = this.bodies;
    for (let d = 0; d < 3; d++) {
      const a = x[3 * m.bodyA + d];
      const b = x[3 * m.bodyB + d];
      const mid = 0.5 * (a + rA[d] + b + rB[d]);
      rA[d] = mid - a;
      rB[d] = mid - b;
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Sweeps

  /** One Gauss-Seidel iteration: every joint and spring once, every manifold MANIFOLD_SWEEPS times in place. */
  private sweepVelocities(): void {
    const ends = this.manifoldEnds;
    for (let n = 0; n < ends[0]; n++) this.solveVelocity(this.list[n]);
    for (let m = 1; m < ends.length; m++) {
      for (let s = 0; s < MANIFOLD_SWEEPS; s++) for (let n = ends[m - 1]; n < ends[m]; n++) this.solveVelocity(this.list[n]);
    }
  }

  private solveVelocity(c: Constraint): void {
    const { v, w } = this.bodies;
    const count = c.block.count;
    const { rhs, dp } = this;
    for (let i = 0; i < count; i++) rhs[i] = this.rowSpeed(c.block, i, c.a, c.b, v, w) + c.bias[i] - c.gamma * c.store[c.at + i];
    multiplyInverse(c.inverse, count, rhs, dp);
    const m = c.friction;
    if (m) {
      const o = c.contact * CONTACT_STRIDE;
      const bound = (m.c[o + STICK] === 1 ? m.muS : m.muD) * m.c[o + LAMBDA];
      let t = c.store[c.at] + dp[0];
      let b = c.store[c.at + 1] + dp[1];
      const size = Math.sqrt(t * t + b * b);
      if (size > bound) {
        t *= bound / size;
        b *= bound / size;
      }
      dp[0] = t - c.store[c.at];
      dp[1] = b - c.store[c.at + 1];
    } else if (count === 1) {
      dp[0] = Math.max(c.lo, Math.min(c.hi, c.store[c.at] + dp[0])) - c.store[c.at];
    }
    for (let i = 0; i < count; i++) {
      c.store[c.at + i] += dp[i];
      this.push(c.block, i, dp[i], c.a, c.b, v, w);
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Position pass

  private correctPositions(): void {
    for (let n = 0; n < this.params.iterations; n++) {
      let worst = 0;
      for (const j of this.joints) if (!j.broken) worst = Math.max(worst, this.correctJoint(j));
      for (const s of this.springs) if (!s.broken && s.desc.mode !== 'spring') worst = Math.max(worst, this.correctSpring(s));
      for (let i = 0; i < this.contacts.count; i++) worst = Math.max(worst, this.correctManifold(this.contacts.manifolds[i]));
      if (worst <= POSITION_TOLERANCE) return;
    }
  }

  /** Each correction returns the largest error it found, before removing its share. */
  private correctJoint(j: DualJoint): number {
    const { rows } = this;
    const { linearStiffness, angularStiffness } = j.desc;
    let worst = 0;
    this.evalJoint(j, rows);
    if (linearStiffness === Infinity) worst = this.correctVector(rows.linear, j.a, j.b);
    if (angularStiffness === Infinity) {
      // The linear correction has turned the bodies.
      this.evalJoint(j, rows);
      worst = Math.max(worst, this.correctVector(rows.angular, j.a, j.b));
    }
    for (const r of [SLIDER, TWIST, SWING]) {
      if ((r === SLIDER ? linearStiffness : angularStiffness) !== Infinity || rows.scalar[r].count === 0) continue;
      this.evalJoint(j, rows);
      if (rows.scalar[r].count > 0) worst = Math.max(worst, this.correctRow(rows.scalar[r], j.a, j.b, j.lo[r], j.hi[r], 0));
    }
    return worst;
  }

  /** The equality rows of a block, solved together. */
  private correctVector(block: RowBlock, a: number, b: number): number {
    const n = block.count;
    if (n === 0) return 0;
    const { K, inverse, error, dp } = this;
    let size = 0;
    for (let i = 0; i < n; i++) size += block.c[i] * block.c[i];
    size = Math.sqrt(size);
    if (size <= POSITION_TOLERANCE) return size;
    const share = BAUMGARTE * Math.min(1, MAX_CORRECTION / size);
    for (let i = 0; i < n; i++) error[i] = share * block.c[i];
    this.effectiveMass(block, a, b, K);
    invertSymmetric(K, n, inverse);
    multiplyInverse(inverse, n, error, dp);
    for (let i = 0; i < n; i++) this.move(block, i, dp[i], a, b);
    return size;
  }

  /** One row with force bounds [lo, hi]: corrected only on the side it can push, leaving `allowed` in place. */
  private correctRow(block: RowBlock, a: number, b: number, lo: number, hi: number, allowed: number): number {
    const C = block.c[0];
    const violated = lo === 0 ? Math.max(0, C - allowed) : hi === 0 ? Math.min(0, C + allowed) : C;
    const size = Math.abs(violated);
    if (size <= POSITION_TOLERANCE) return size;
    this.effectiveMass(block, a, b, this.K);
    if (this.K[0] > 0) this.move(block, 0, (BAUMGARTE * Math.max(-MAX_CORRECTION, Math.min(MAX_CORRECTION, violated))) / this.K[0], a, b);
    return size;
  }

  private correctSpring(s: DualSpring): number {
    if (!this.evalSpring(s, this.springRow)) return 0;
    return this.correctRow(this.springRow, s.a, s.b, s.desc.mode === 'rope' ? 0 : -Infinity, Infinity, 0);
  }

  private correctManifold(m: Manifold): number {
    const e = m.basis;
    const rA = this.armsA;
    const rB = this.armsB;
    let worst = 0;
    for (let k = 0; k < m.count; k++) {
      this.contactArms(m, k, rA, rB);
      const C = this.separation(m, k, rA, rB);
      this.shareArms(m, rA, rB);
      this.springRow.setLinear(0, C, e[0], e[1], e[2], rA[0], rA[1], rA[2], rB[0], rB[1], rB[2]);
      this.springRow.count = 1;
      // A dead band on top of the slop, as Box2D keeps one. Correcting every micrometre of penetration tilts a box whose
      // corners are solved one after the other, and tall stacks start to whirl.
      worst = Math.max(worst, this.correctRow(this.springRow, m.bodyA, m.bodyB, 0, Infinity, 0.5 * this.params.contactSlop));
    }
    return worst;
  }

  /** A contact sticks into the next step unless its friction impulse ended on the cone. */
  private decideStick(): void {
    for (let n = 0; n < this.used; n++) {
      const c = this.list[n];
      const m = c.friction;
      if (!m) continue;
      const o = c.contact * CONTACT_STRIDE;
      const normal = m.c[o + LAMBDA];
      const bound = (m.c[o + STICK] === 1 ? m.muS : m.muD) * normal;
      const size = Math.hypot(c.store[c.at], c.store[c.at + 1]);
      m.c[o + STICK] = normal === 0 || size < bound * (1 - 1e-9) ? 1 : 0;
    }
  }
}

function copyBlock(from: RowBlock, to: RowBlock): void {
  to.count = from.count;
  to.lin.set(from.lin);
  to.angA.set(from.angA);
  to.angB.set(from.angB);
  to.c.set(from.c);
}

/** Inverse of a symmetric positive semidefinite matrix of order n <= 3 (stride 3). A singular one gives zero. */
function invertSymmetric(K: Float64Array, n: number, out: Float64Array): void {
  out.fill(0);
  if (n === 1) {
    if (K[0] > 0) out[0] = 1 / K[0];
    return;
  }
  if (n === 2) {
    const det = K[0] * K[4] - K[1] * K[1];
    if (!(det > 0)) return;
    out[0] = K[4] / det;
    out[4] = K[0] / det;
    out[1] = out[3] = -K[1] / det;
    return;
  }
  const a = K[4] * K[8] - K[5] * K[5];
  const b = K[2] * K[5] - K[1] * K[8];
  const c = K[1] * K[5] - K[2] * K[4];
  const det = K[0] * a + K[1] * b + K[2] * c;
  if (!(det > 0)) return;
  out[0] = a / det;
  out[1] = out[3] = b / det;
  out[2] = out[6] = c / det;
  out[4] = (K[0] * K[8] - K[2] * K[2]) / det;
  out[5] = out[7] = (K[1] * K[2] - K[0] * K[5]) / det;
  out[8] = (K[0] * K[4] - K[1] * K[1]) / det;
}

function multiplyInverse(inverse: Float64Array, n: number, rhs: Float64Array, out: Float64Array): void {
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += inverse[3 * i + j] * rhs[j];
    out[i] = s;
  }
}
