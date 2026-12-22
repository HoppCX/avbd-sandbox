// Rigid-body XPBD: Mueller et al., "Detailed Rigid Body Simulation with Extended Position Based Dynamics" (SCA 2020), with
// the multiplier formulation of Macklin et al., "XPBD" (MIG 2016).
//
// One substep: detect contacts, integrate velocities to a predicted pose, then sweep the constraints params.iterations
// times, correcting positions and rotations through the generalised inverse masses. Velocities follow from the change of
// pose, and a final velocity pass applies dynamic friction and removes the normal velocity that depenetration created
// (restitution 0). The two variants of the paper are two settings: many substeps of one iteration (Mueller), or one
// substep of many iterations (Macklin), where the accumulated multipliers make compliance independent of the count.

import type { SceneDesc, SolverParams } from '../scene/types.ts';
import { CONTACT_STRIDE, LAMBDA, type Manifold } from './contacts.ts';
import { DualWorld, JointRows, MANIFOLD_SWEEPS, MOTOR, rotate, RowBlock, SCALAR_ROWS, SLIDER, type DualJoint, type DualSpring } from './si-common.ts';

export class XpbdWorld extends DualWorld {
  private readonly rows = new JointRows();
  private readonly row = new RowBlock();
  private readonly contactRow = new RowBlock();
  private readonly K = new Float64Array(9);
  private readonly rA = new Float64Array(3);
  private readonly rB = new Float64Array(3);
  private readonly motion = new Float64Array(3);

  constructor(scene: SceneDesc, params: Partial<SolverParams> = {}) {
    super(scene, params);
  }

  protected forcePerMultiplier(h: number): number {
    return 1 / (h * h);
  }

  /** Multipliers of vector constraints are kept as world vectors. */
  protected multiplierAlong(P: Float64Array, axes: Float64Array, i: number): number {
    return P[0] * axes[3 * i] + P[1] * axes[3 * i + 1] + P[2] * axes[3 * i + 2];
  }

  protected substep(h: number): void {
    const { iterations } = this.params;
    this.beginSubstep(h);
    this.resetMultipliers(h);
    this.predict(h);
    for (let n = 0; n < iterations; n++) {
      for (const j of this.joints) if (!j.broken) this.solveJoint(j, h);
      for (const s of this.springs) if (!s.broken) this.solveSpring(s, h);
      for (let i = 0; i < this.contacts.count; i++) {
        for (let s = 0; s < MANIFOLD_SWEEPS; s++) this.solveManifold(this.contacts.manifolds[i]);
      }
    }
    this.deriveVelocities(h);
    for (let i = 0; i < this.contacts.count; i++) this.contactVelocities(this.contacts.manifolds[i], h);
    this.damp(h);
    this.recordPenetration();
  }

  private resetMultipliers(h: number): void {
    for (const j of this.joints) {
      if (j.broken) continue;
      this.prepareJoint(j, h);
      j.linearP.fill(0);
      j.angularP.fill(0);
      j.scalarP.fill(0);
    }
    for (const s of this.springs) s.p[0] = 0;
    for (let i = 0; i < this.contacts.count; i++) {
      const m = this.contacts.manifolds[i];
      for (let k = 0; k < m.count; k++) m.c.fill(0, k * CONTACT_STRIDE + LAMBDA, k * CONTACT_STRIDE + LAMBDA + 3);
    }
  }

  private predict(h: number): void {
    const { v, w } = this.bodies;
    this.predictVelocities(h);
    this.advanceKinematic(h);
    for (const i of this.dynamic) {
      const o = 3 * i;
      this.integrate(i, h, v[o], v[o + 1], v[o + 2], w[o], w[o + 1], w[o + 2]);
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Position solve

  private solveJoint(j: DualJoint, h: number): void {
    const { rows } = this;
    const { linearStiffness, angularStiffness } = j.desc;
    const linear = 1 / (linearStiffness * h * h);
    const angular = 1 / (angularStiffness * h * h);
    this.evalJoint(j, rows);
    if (rows.angular.count > 0) {
      this.solveVector(rows.angular, rows.angular.angA, j.angularP, angular, j.a, j.b);
      this.evalJoint(j, rows);
    }
    for (let r = 0; r < SCALAR_ROWS; r++) {
      const block = rows.scalar[r];
      if (block.count === 0) continue;
      const compliance = r === MOTOR ? 0 : r === SLIDER ? linear : angular;
      this.effectiveMass(block, j.a, j.b, this.K);
      const w = this.K[0] + compliance;
      if (!(w > 0)) continue;
      const old = j.scalarP[r];
      const p = Math.max(j.lo[r] * h * h, Math.min(j.hi[r] * h * h, old + (block.c[0] - compliance * old) / w));
      j.scalarP[r] = p;
      this.move(block, 0, p - old, j.a, j.b);
      this.evalJoint(j, rows);
    }
    if (rows.linear.count > 0) this.solveVector(rows.linear, rows.linear.lin, j.linearP, linear, j.a, j.b);
  }

  /**
   * A constraint on a vector (anchor distance, relative rotation) as Mueller et al. solve it: one scalar correction along
   * the current error. `axes` are the rows' world directions; P is the accumulated multiplier as a world vector.
   */
  private solveVector(block: RowBlock, axes: Float64Array, P: Float64Array, compliance: number, a: number, b: number): void {
    const e = this.motion;
    let size = 0;
    for (let i = 0; i < block.count; i++) {
      const o = 3 * i;
      e[i] = block.c[i] - compliance * (axes[o] * P[0] + axes[o + 1] * P[1] + axes[o + 2] * P[2]);
      size += e[i] * e[i];
    }
    size = Math.sqrt(size);
    if (size < 1e-14) return;
    const along = this.row;
    along.lin.fill(0, 0, 3);
    along.angA.fill(0, 0, 3);
    along.angB.fill(0, 0, 3);
    for (let i = 0; i < block.count; i++) {
      const s = e[i] / size;
      for (let k = 0; k < 3; k++) {
        along.lin[k] += s * block.lin[3 * i + k];
        along.angA[k] += s * block.angA[3 * i + k];
        along.angB[k] += s * block.angB[3 * i + k];
      }
    }
    along.count = 1;
    this.effectiveMass(along, a, b, this.K);
    const w = this.K[0] + compliance;
    if (!(w > 0)) return;
    const dp = size / w;
    for (let i = 0; i < block.count; i++) for (let k = 0; k < 3; k++) P[k] += dp * (e[i] / size) * axes[3 * i + k];
    this.move(along, 0, dp, a, b);
  }

  private solveSpring(s: DualSpring, h: number): void {
    const { row } = this;
    if (!this.evalSpring(s, row)) return;
    const { mode, stiffness, damping } = s.desc;
    const soft = mode === 'spring';
    const compliance = soft ? 1 / (stiffness * h * h) : 0;
    // Macklin et al., Eq. 26: gamma = alpha~ beta~ / h, with beta~ = h^2 damping.
    const gamma = soft ? damping / (stiffness * h) : 0;
    this.effectiveMass(row, s.a, s.b, this.K);
    const w = (1 + gamma) * this.K[0] + compliance;
    if (!(w > 0)) return;
    const old = s.p[0];
    let p = old + (row.c[0] - compliance * old + gamma * this.stretchSinceStart(s, row)) / w;
    if (mode === 'rope') p = Math.max(0, p);
    s.p[0] = p;
    this.move(row, 0, p - old, s.a, s.b);
  }

  /** n . (dpA - dpB): how far the spring's ends have separated since x^t. */
  private stretchSinceStart(s: DualSpring, row: RowBlock): number {
    const { x, xt, q, qt } = this.bodies;
    const { a, b, desc } = s;
    let sum = 0;
    const now = this.rA;
    const then = this.rB;
    for (const [body, anchor, sign] of [[a, desc.anchorA, 1], [b, desc.anchorB, -1]] as const) {
      rotate(q, 4 * body, 1, anchor[0], anchor[1], anchor[2], now);
      rotate(qt, 4 * body, 1, anchor[0], anchor[1], anchor[2], then);
      for (let k = 0; k < 3; k++) sum += sign * row.lin[k] * (x[3 * body + k] - xt[3 * body + k] + now[k] - then[k]);
    }
    return sum;
  }

  /** Normal correction, then static friction if the multiplier stays inside the cone (Mueller et al., Sec. 3.5). */
  private solveManifold(m: Manifold): void {
    const { rA, rB, K, contactRow: row, motion } = this;
    const { c, basis: e, bodyA: a, bodyB: b } = m;
    for (let k = 0; k < m.count; k++) {
      const o = k * CONTACT_STRIDE;
      this.contactArms(m, k, rA, rB);
      const C = this.separation(m, k, rA, rB);
      const old = c[o + LAMBDA];
      if (C <= 0 && old === 0) continue;
      row.setLinear(0, C, e[0], e[1], e[2], rA[0], rA[1], rA[2], rB[0], rB[1], rB[2]);
      row.count = 1;
      this.effectiveMass(row, a, b, K);
      if (!(K[0] > 0)) continue;
      const pn = Math.max(0, old + C / K[0]);
      c[o + LAMBDA] = pn;
      this.move(row, 0, pn - old, a, b);
      if (pn === 0 || m.muS === 0) continue;

      this.contactArms(m, k, rA, rB);
      for (let d = 0; d < 3; d++) motion[d] = this.pointMotion(m, o, d, rA, rB);
      const t = e[3] * motion[0] + e[4] * motion[1] + e[5] * motion[2];
      const s = e[6] * motion[0] + e[7] * motion[1] + e[8] * motion[2];
      const slip = Math.sqrt(t * t + s * s);
      if (slip < 1e-14) continue;
      row.setLinear(
        0, slip, (t * e[3] + s * e[6]) / slip, (t * e[4] + s * e[7]) / slip, (t * e[5] + s * e[8]) / slip,
        rA[0], rA[1], rA[2], rB[0], rB[1], rB[2],
      );
      this.effectiveMass(row, a, b, K);
      if (!(K[0] > 0)) continue;
      const dp = slip / K[0];
      const pt = c[o + LAMBDA + 1] + (dp * t) / slip;
      const pb = c[o + LAMBDA + 2] + (dp * s) / slip;
      if (Math.sqrt(pt * pt + pb * pb) > m.muS * pn) continue;
      c[o + LAMBDA + 1] = pt;
      c[o + LAMBDA + 2] = pb;
      this.move(row, 0, dp, a, b);
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Velocities

  private deriveVelocities(h: number): void {
    const { x, xt, q, qt, v, w } = this.bodies;
    for (const i of this.dynamic) {
      const o = 3 * i;
      for (let k = 0; k < 3; k++) v[o + k] = (x[o + k] - xt[o + k]) / h;
      const at = 4 * i;
      // Rotation vector of q (q^t)^-1.
      const ax = q[at];
      const ay = q[at + 1];
      const az = q[at + 2];
      const aw = q[at + 3];
      const bx = qt[at];
      const by = qt[at + 1];
      const bz = qt[at + 2];
      const bw = qt[at + 3];
      const rx = bw * ax - aw * bx - ay * bz + az * by;
      const ry = bw * ay - aw * by - az * bx + ax * bz;
      const rz = bw * az - aw * bz - ax * by + ay * bx;
      const c = aw * bw + ax * bx + ay * by + az * bz;
      const sine = Math.sqrt(rx * rx + ry * ry + rz * rz);
      const scale = ((sine > 1e-9 ? (2 * Math.atan2(sine, Math.abs(c))) / sine : 2) * (c < 0 ? -1 : 1)) / h;
      w[o] = rx * scale;
      w[o + 1] = ry * scale;
      w[o + 2] = rz * scale;
    }
  }

  /**
   * The velocity pass of one contact: zero normal velocity (restitution 0), then dynamic friction bounded by mu_d times
   * the normal impulse of the substep. That impulse is p_n / h from the position solve plus what the line before had to
   * add: with four corners, one position sweep leaves part of the weight to this pass, and Mueller's bound of p_n alone
   * makes a sliding box some 15% too slippery.
   */
  private contactVelocities(m: Manifold, h: number): void {
    const { rA, rB, K, contactRow: row } = this;
    const { c, basis: e, bodyA: a, bodyB: b } = m;
    const { v, w } = this.bodies;
    for (let k = 0; k < m.count; k++) {
      const pn = c[k * CONTACT_STRIDE + LAMBDA];
      if (pn === 0) continue;
      this.contactArms(m, k, rA, rB);
      row.setLinear(0, 0, e[0], e[1], e[2], rA[0], rA[1], rA[2], rB[0], rB[1], rB[2]);
      row.count = 1;
      this.effectiveMass(row, a, b, K);
      if (!(K[0] > 0)) continue;
      const stop = this.rowSpeed(row, 0, a, b, v, w) / K[0];
      this.push(row, 0, stop, a, b, v, w);
      const bound = m.muD * Math.max(0, pn / h + stop);
      if (bound === 0) continue;

      // Tangential velocity from rows along t and b.
      row.setLinear(0, 0, e[3], e[4], e[5], rA[0], rA[1], rA[2], rB[0], rB[1], rB[2]);
      row.setLinear(1, 0, e[6], e[7], e[8], rA[0], rA[1], rA[2], rB[0], rB[1], rB[2]);
      const vt = this.rowSpeed(row, 0, a, b, v, w);
      const vb = this.rowSpeed(row, 1, a, b, v, w);
      const speed = Math.sqrt(vt * vt + vb * vb);
      if (speed < 1e-12) continue;
      row.setLinear(
        0, 0, (vt * e[3] + vb * e[6]) / speed, (vt * e[4] + vb * e[7]) / speed, (vt * e[5] + vb * e[8]) / speed,
        rA[0], rA[1], rA[2], rB[0], rB[1], rB[2],
      );
      this.effectiveMass(row, a, b, K);
      if (K[0] > 0) this.push(row, 0, Math.min(bound, speed / K[0]), a, b, v, w);
    }
  }
}
