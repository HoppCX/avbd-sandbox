// Every constraint type of the reference solver, checked against finite differences, conservation laws and closed-form
// results.
import { describe, expect, it } from 'vitest';
import { CpuWorld, type RowInfo } from '../../src/cpu/world.ts';
import * as Q from '../../src/math/quat.ts';
import { createRng } from '../../src/math/rng.ts';
import * as V from '../../src/math/vec.ts';
import type { AngularMode, JointDesc, Quat, SceneDesc, Vec3 } from '../../src/scene/types.ts';
import { addBody, addBox, addCollider, addGround, addJoint, addSphere, addSpring, addTet, boxInertia, emptyScene } from './avbd-scenes.ts';

const NO_GRAVITY = { gravity: [0, 0, 0] as Vec3, angularDamping: 0 };
const pos = (w: CpuWorld, i: number): Vec3 => w.bodies.position(i);
const vel = (w: CpuWorld, i: number): Vec3 => [w.bodies.v[3 * i], w.bodies.v[3 * i + 1], w.bodies.v[3 * i + 2]];
const spin = (w: CpuWorld, i: number): Vec3 => [w.bodies.w[3 * i], w.bodies.w[3 * i + 1], w.bodies.w[3 * i + 2]];
const rot = (w: CpuWorld, i: number): Quat => [w.bodies.q[4 * i], w.bodies.q[4 * i + 1], w.bodies.q[4 * i + 2], w.bodies.q[4 * i + 3]];
const run = (w: CpuWorld, steps: number, each?: (step: number) => void): CpuWorld => {
  for (let i = 0; i < steps; i++) {
    w.step();
    each?.(i);
  }
  return w;
};
const rows = (w: CpuWorld, kind: RowInfo['kind']): RowInfo[] => {
  const list: RowInfo[] = [];
  w.visitRows((r) => r.kind === kind && list.push({ ...r }));
  return list;
};
const near = (a: readonly number[], b: readonly number[], tolerance: number): void =>
  a.forEach((v, i) => expect(Math.abs(v - b[i]), `component ${i}: ${v} against ${b[i]}`).toBeLessThan(tolerance));

/** Two boxes joined at a corner, body A held by the world when `fixed`. */
function pair(angular: AngularMode, extra: Partial<JointDesc> = {}, fixed = true): SceneDesc {
  const s = emptyScene();
  addBody(s, fixed ? { motion: 'static' } : { mass: 2, inertia: [0.3, 0.2, 0.4] });
  addBody(s, { pos: [1, 0, 0], mass: 3, inertia: [0.2, 0.5, 0.6] });
  addJoint(s, 0, 1, [0.5, 0, 0], [-0.5, 0, 0], { angular, ...extra });
  return s;
}

describe('joint Jacobians', () => {
  // The solver keeps its row evaluation private; this is the slice of it that the check needs.
  interface Rows {
    evalJoint(j: unknown): void;
    joints: { a: number; b: number }[];
    rowOn: Uint8Array;
    rowC: Float64Array;
    rowLin: Float64Array;
    rowAngA: Float64Array;
    rowAngB: Float64Array;
  }
  const modes: [string, AngularMode, number][] = [
    ['ball', { type: 'free' }, 0],
    // The rows of welds and hinges use the small-error form of the Jacobian from the architecture note: exact at zero error.
    ['weld', { type: 'fixed' }, 1e-4],
    ['hinge', { type: 'hinge', limit: [-1, 1], motor: { speed: 1, maxTorque: 1 } }, 1e-4],
    ['cone', { type: 'cone', swing: 0.5, twist: [-0.3, 0.3] }, 0],
  ];
  for (const [name, angular, error] of modes) {
    it(`agrees with finite differences: ${name}`, () => {
      const rng = createRng(17);
      for (let trial = 0; trial < 20; trial++) {
        const q = (): Quat => Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
        const scene = emptyScene();
        const [qa, frameA, frameB] = [q(), q(), q()];
        // B's joint frame relative to A's: exact alignment for equality rows, a finite swing and twist otherwise.
        const bend = Q.fromRotationVector(V.scale([rng.gauss(), rng.gauss(), rng.gauss()], error || 0.4));
        const qb = Q.normalize(Q.mul(Q.mul(Q.mul(qa, frameA), bend), Q.conj(frameB)));
        for (const rotation of [qa, qb]) addBody(scene, { pos: [rng.gauss(), rng.gauss(), rng.gauss()], rot: rotation, inertia: [1, 2, 2.5] });
        const arm = (): Vec3 => [rng.gauss(), rng.gauss(), rng.gauss()];
        addJoint(scene, 0, 1, arm(), arm(), { angular, frameA, frameB });
        const w = new CpuWorld(scene);
        const s = w as unknown as Rows;
        // Gives the joint its effective inertia, without which angular rows stay off.
        w.setParams({ iterations: 0, ...NO_GRAVITY });
        w.step();
        s.evalJoint(s.joints[0]);
        const J = { on: [...s.rowOn], lin: [...s.rowLin], a: [...s.rowAngA], b: [...s.rowAngB] };
        expect(J.on.reduce((x, y) => x + y)).toBe({ ball: 3, weld: 6, hinge: 7, cone: 6 }[name]);
        const { x, q: quats } = w.bodies;
        const e = 1e-6;
        const nudged = (body: number, dof: number, sign: number): number[] => {
          const old = [x[3 * body + dof % 3], ...quats.slice(4 * body, 4 * body + 4)];
          if (dof < 3) x[3 * body + dof] += sign * e;
          else {
            const r: Vec3 = [0, 0, 0];
            r[dof - 3] = sign * e;
            quats.set(Q.mul(Q.fromRotationVector(r), rot(w, body)), 4 * body);
          }
          s.evalJoint(s.joints[0]);
          const C = [...s.rowC];
          x[3 * body + dof % 3] = old[0];
          quats.set(old.slice(1), 4 * body);
          return C;
        };
        for (let body = 0; body < 2; body++) {
          for (let dof = 0; dof < 6; dof++) {
            const [hi, lo] = [nudged(body, dof, 1), nudged(body, dof, -1)];
            for (let r = 0; r < 7; r++) {
              if (!J.on[r]) continue;
              const exact = (hi[r] - lo[r]) / (2 * e);
              const mine = dof < 3 ? (body ? -1 : 1) * J.lin[3 * r + dof] * (r < 3 ? 1 : 0) : (body ? J.b : J.a)[3 * r + dof - 3];
              expect(Math.abs(mine - exact), `row ${r}, body ${body}, dof ${dof}: ${mine} against ${exact}`).toBeLessThan(1e-6 + 20 * error);
            }
          }
        }
      }
    });
  }
});

describe('free motion', () => {
  it('falls exactly like the discrete parabola', () => {
    const s = emptyScene();
    addSphere(s, [0, 100, 0], 0.5, 3, { linVel: [1, 2, 0] });
    addSphere(s, [5, 100, 0], 0.5, 3, { gravityScale: 0 });
    const w = run(new CpuWorld(s), 60);
    // Implicit Euler: y = v t - g h^2 n (n + 1) / 2
    near(pos(w, 0), [1, 100 + 2 - (9.81 * 60 * 61) / 7200, 0], 1e-9);
    near(pos(w, 1), [5, 100, 0], 1e-12);
  });
  it('keeps momentum and the energy of a tumbling plate, and lets it precess', () => {
    const s = emptyScene();
    addBody(s, { mass: 1, inertia: [0.1, 0.5, 0.42], angVel: [0.2, 0.3, 6], linVel: [1, 0, 0] });
    const w = new CpuWorld(s, NO_GRAVITY);
    const [L0, E0] = [w.angularMomentum(), w.kineticEnergy()];
    let flips = 0;
    let last = 0;
    run(w, 1200, () => {
      expect(w.kineticEnergy()).toBeLessThan(E0 * 1.0005);
      const axis = Q.rotateInv(rot(w, 0), spin(w, 0))[2];
      if (axis * last < 0) flips++;
      last = axis;
    });
    expect(w.kineticEnergy()).toBeGreaterThan(0.98 * E0);
    // |L| of the average velocity over a step is slightly short of the true one, by (w h)^2 / 12.
    near(w.angularMomentum(), L0, 0.03 * V.length(L0));
    near(w.linearMomentum(), [1, 0, 0], 1e-10);
    // Spin about the middle axis is unstable (Dzhanibekov): it must flip over. Without gyroscopic terms it never does.
    expect(flips).toBeGreaterThan(2);
  });
  it('precesses a fast top at the rate m g r / (I w)', () => {
    const s = emptyScene();
    const ground = addBody(s, { motion: 'static' });
    const rate = 60;
    const tilt = Q.fromAxisAngle([0, 0, 1], -0.5);
    const top = addBody(s, { pos: Q.rotate(tilt, [0, 0.5, 0]), rot: tilt, mass: 1, inertia: [0.03, 0.05, 0.03], angVel: Q.rotate(tilt, [0, rate, 0]) });
    addJoint(s, ground, top, [0, 0, 0], [0, -0.5, 0]);
    const w = new CpuWorld(s, { angularDamping: 0, iterations: 5, substeps: 10 });
    const heading = (): number => Math.atan2(-pos(w, top)[2], pos(w, top)[0]);
    let turned = 0;
    let previous = heading();
    run(w, 60, () => {
      const now = heading();
      turned += Math.atan2(Math.sin(now - previous), Math.cos(now - previous));
      previous = now;
    });
    // 9.81 * 0.5 / (0.05 * 60) = 1.635 rad/s. Substeps are needed because the top turns by a full radian per tick.
    expect(turned).toBeGreaterThan(1.635 * 0.85);
    expect(turned).toBeLessThan(1.635 * 1.15);
  });
});

describe('momentum', () => {
  it('is conserved by joints, springs, tets and contacts without gravity', () => {
    const s = emptyScene();
    const half: Vec3 = [0.3, 0.2, 0.25];
    const v = (k: number): Vec3 => [Math.sin(k), Math.cos(2 * k), Math.sin(3 * k + 1)];
    for (let i = 0; i < 6; i++) addBox(s, [0.7 * i, 0, 0], half, 1 + i, { linVel: v(i), angVel: v(i + 9) });
    addJoint(s, 0, 1, [0.35, 0, 0], [-0.35, 0, 0]);
    addJoint(s, 1, 2, [0.35, 0, 0], [-0.35, 0, 0], { angular: { type: 'fixed' } });
    addJoint(s, 2, 3, [0.35, 0, 0], [-0.35, 0, 0], { angular: { type: 'hinge', motor: { speed: 3, maxTorque: 50 } } });
    addJoint(s, 3, 4, [0.35, 0, 0], [-0.35, 0, 0], { angular: { type: 'cone', swing: 0.3, twist: [-0.2, 0.2] } });
    addSpring(s, 4, 5, 0.5, { stiffness: 500, damping: 2, anchorA: [0.1, 0.2, 0] });
    const p = [0, 1, 2, 3].map((i) => addBody(s, { pos: [i === 1 ? 1 : 0, i === 2 ? 3 : 2, i === 3 ? 1 : 0], mass: 0.5 + i, linVel: v(i) }));
    addTet(s, [p[0], p[1], p[2], p[3]], 500, 2000, 0.01);
    // Two balls that collide with friction.
    addSphere(s, [0, -5, 0], 0.5, 1, { linVel: [2, 0, 0], angVel: [0, 0, 30] });
    addSphere(s, [2, -4.7, 0], 0.5, 4);
    const w = new CpuWorld(s, { ...NO_GRAVITY, iterations: 40 });
    const [P, L] = [w.linearMomentum(), w.angularMomentum()];
    let touched = false;
    run(w, 120, () => (touched ||= w.contacts.count > 0));
    expect(touched).toBe(true);
    // Not machine precision: Gauss-Seidel solves each body's equation in turn, so the last ones moved unbalance the first.
    near(w.linearMomentum(), P, 0.01 * V.length(P));
    near(w.angularMomentum(), L, 0.04 * V.length(L));
  });
  it('transfers it fully between two equal balls when they stop against each other', () => {
    const s = emptyScene();
    addSphere(s, [0, 0, 0], 0.5, 2, { linVel: [4, 0, 0] });
    addSphere(s, [3, 0, 0], 0.5, 2);
    const w = run(new CpuWorld(s, NO_GRAVITY), 120);
    // Inelastic: both move on at the mean speed.
    expect(vel(w, 0)[0]).toBeCloseTo(2, 2);
    expect(vel(w, 1)[0]).toBeCloseTo(2, 2);
    expect(pos(w, 1)[0] - pos(w, 0)[0]).toBeGreaterThan(0.99);
  });
});

describe('joints', () => {
  it('swings a ball joint like a physical pendulum', () => {
    const s = pair({ type: 'free' });
    const w = new CpuWorld(s, { iterations: 10, angularDamping: 0 });
    let first = 0;
    run(w, 100, (i) => {
      if (first === 0 && pos(w, 1)[0] < 0.5) first = i + 1;
      expect(w.jointError().max).toBeLessThan(2e-3);
    });
    // From horizontal to vertical: T/4 for 90 degrees, 1.18034 pi/2 sqrt((I + m l^2) / (m g l))
    const quarter = 1.18034 * (Math.PI / 2) * Math.sqrt((0.6 + 3 * 0.25) / (3 * 9.81 * 0.5));
    expect(first / 60).toBeGreaterThan(quarter - 0.03);
    expect(first / 60).toBeLessThan(quarter + 0.04);
  });
  it('reports the weight as joint force and the moment as joint torque', () => {
    const w = run(new CpuWorld(pair({ type: 'fixed' })), 240);
    const l = rows(w, 'joint').map((r) => r.lambda);
    // The joint pushes B with +lambda along the axes of A.
    near(l.slice(0, 3), [0, 3 * 9.81, 0], 0.02);
    expect(Math.abs(l[5])).toBeCloseTo(3 * 9.81 * 0.5, 1);
    near(pos(w, 1), [1, 0, 0], 2e-3);
    expect(V.length(vel(w, 1))).toBeLessThan(1e-4);
  });
  it('stops a hinge at both limits, about the right axis', () => {
    // Hinge axis z: frame X maps onto world z.
    const frame = Q.fromTo([1, 0, 0], [0, 0, 1]);
    for (const [gravity, end] of [[-9.81, -0.4], [9.81, 0.7]] as const) {
      const s = pair({ type: 'hinge', limit: [-0.4, 0.7] }, { frameA: frame, frameB: frame });
      const w = run(new CpuWorld(s, { gravity: [0, gravity, 3] }), 300);
      near(Q.toRotationVector(rot(w, 1)), [0, 0, end], 3e-3);
      expect(V.length(spin(w, 1))).toBeLessThan(1e-3);
    }
  });
  it('drives a motor at its speed until the torque limit', () => {
    const frame = Q.fromTo([1, 0, 0], [0, 1, 0]);
    const turn = (maxTorque: number, speed: number, steps: number): number => {
      const s = pair({ type: 'hinge', motor: { speed, maxTorque } }, { frameA: frame, frameB: frame });
      return spin(run(new CpuWorld(s, { angularDamping: 0 }), steps), 1)[1];
    };
    expect(turn(1000, 5, 60)).toBeCloseTo(5, 3);
    expect(turn(1000, -5, 60)).toBeCloseTo(-5, 3);
    // tau t / I with I = 0.5 + 3 * 0.5^2 about the hinge
    expect(turn(2, 5, 60)).toBeCloseTo(2 / 1.25, 1);
    const s = pair({ type: 'hinge', motor: { speed: 1, maxTorque: 100 } }, { frameA: frame, frameB: frame });
    const w = run(new CpuWorld(s, { angularDamping: 0 }), 30);
    w.setMotorSpeed(0, -2);
    expect(spin(run(w, 60), 1)[1]).toBeCloseTo(-2, 3);
  });
  it('lets a slider travel within its limits only', () => {
    for (const [g, x] of [[5, 1.8], [-5, 0.7]] as const) {
      const s = pair({ type: 'fixed' }, { linear: [false, true, true], sliderLimit: [-0.3, 0.8] });
      const w = run(new CpuWorld(s, { gravity: [g, -9.81, 0] }), 240);
      near(pos(w, 1), [x, 0, 0], 4e-3);
      near(Q.toRotationVector(rot(w, 1)), [0, 0, 0], 4e-3);
    }
  });
  it('holds a cone joint inside its swing and twist limits', () => {
    const s = pair({ type: 'cone', swing: 0.5, twist: [-0.2, 0.3] });
    const w = run(new CpuWorld(s), 300);
    const axis = Q.rotate(rot(w, 1), [1, 0, 0]);
    expect(Math.acos(axis[0])).toBeCloseTo(0.5, 2);
    expect(axis[1]).toBeLessThan(0);
    // Twist hard against each end in turn.
    for (const [push, end] of [[8, 0.3], [-8, -0.2]]) {
      const t = new CpuWorld(s, NO_GRAVITY);
      run(t, 90, () => t.setBodyVelocity(1, [0, 0, 0], [push, 0, 0]));
      run(t, 60);
      const r = Q.toRotationVector(rot(t, 1));
      expect(r[0]).toBeGreaterThan(-0.2 - 0.02);
      expect(r[0]).toBeLessThan(0.3 + 0.02);
      expect(Math.abs(r[0] - end)).toBeLessThan(0.25);
    }
  });
  it('gives a soft joint its real stiffness', () => {
    const s = pair({ type: 'fixed' }, { linearStiffness: 2000 });
    const w = run(new CpuWorld(s, { iterations: 20 }), 900);
    expect(pos(w, 1)[1]).toBeCloseTo((-3 * 9.81) / 2000, 3);
  });
  it('bends a pole of sprung hinges as far as statics says', () => {
    const SEGMENTS = 8, LENGTH = 0.3, MASS = 0.5, STIFFNESS = 1500;
    const s = emptyScene();
    addBox(s, [-LENGTH / 2, 0, 0], [LENGTH / 2, 0.05, 0.05], 1, { motion: 'static' });
    for (let i = 0; i < SEGMENTS; i++) {
      const id = addBox(s, [(i + 0.5) * LENGTH, 0, 0], [LENGTH / 2, 0.05, 0.05], MASS);
      addJoint(s, id - 1, id, [LENGTH / 2, 0, 0], [-LENGTH / 2, 0, 0], { angular: { type: 'fixed' }, angularStiffness: STIFFNESS });
    }
    let sag = 0;
    for (let hinge = 0; hinge < SEGMENTS; hinge++) {
      let moment = 0;
      for (let i = hinge; i < SEGMENTS; i++) moment += MASS * 9.81 * (i + 0.5 - hinge) * LENGTH;
      sag += (moment / STIFFNESS) * (SEGMENTS - 0.5 - hinge) * LENGTH;
    }
    const w = run(new CpuWorld(s, { iterations: 30 }), 1200);
    expect(-pos(w, SEGMENTS)[1] / sag).toBeCloseTo(1, 1);
  });
  it('breaks above its force limit, not below, and lets the pieces collide', () => {
    for (const [limit, breaks] of [[20, true], [60, false]] as const) {
      const s = emptyScene();
      addBox(s, [0, 0, 0], [0.5, 0.5, 0.5], 1, { motion: 'static' });
      addBox(s, [0, 0.9, 0], [0.4, 0.4, 0.4], 3);
      addJoint(s, 0, 1, [0, 0.5, 0], [0, -0.4, 0], { breakForce: limit });
      const w = run(new CpuWorld(s), 240);
      expect(w.isJointBroken(0)).toBe(breaks);
      // Standing on the lower box either way; without collision a broken pair would fall through.
      expect(pos(w, 1)[1]).toBeCloseTo(0.9, 2);
      expect(w.contacts.count).toBe(breaks ? 1 : 0);
    }
  });
});

describe('breaking', () => {
  // In the step in which it breaks a link may pass on its strength times the length of the step, and not whatever would hold the other side.
  const h = 1 / 60;
  it('passes on no more than the strength of a joint: force', () => {
    const s = emptyScene();
    addBody(s, { pos: [0, 0, 0], mass: 1000, inertia: [100, 100, 100], linVel: [18, 0, 24] });
    addBody(s, { pos: [1, 0, 0], mass: 1, inertia: [0.1, 0.1, 0.1] });
    addJoint(s, 0, 1, [1, 0, 0], [0, 0, 0], { breakForce: 600 });
    const w = run(new CpuWorld(s, NO_GRAVITY), 1);
    expect(w.isJointBroken(0)).toBe(true);
    // The direction leans towards that of the load the joint is used to, along which it is stiffer.
    expect(V.length(vel(w, 1))).toBeCloseTo(600 * h, 1);
    near(w.linearMomentum(), [18_000, 0, 24_000], 0.5);
  });
  it('passes on no more than the strength of a joint: torque', () => {
    const s = emptyScene();
    addBody(s, { mass: 1000, inertia: [100, 100, 100], angVel: [0, 12, 16] });
    addBody(s, { inertia: [0.1, 0.1, 0.1] });
    addJoint(s, 0, 1, [0, 0, 0], [0, 0, 0], { angular: { type: 'fixed' }, breakTorque: 30 });
    const w = run(new CpuWorld(s, NO_GRAVITY), 1);
    expect(w.isJointBroken(0)).toBe(true);
    near(spin(w, 1), [0, (0.6 * 30 * h) / 0.1, (0.8 * 30 * h) / 0.1], 0.05);
  });
  for (const mode of ['rope', 'rod', 'spring'] as const) {
    it(`passes on no more than the strength of a ${mode}`, () => {
      const s = emptyScene();
      addBody(s, { mass: 1000, linVel: [-30, 0, 0] });
      addBody(s, { pos: [1, 0, 0] });
      addSpring(s, 0, 1, 1, { mode, stiffness: mode === 'spring' ? 1e5 : Infinity, breakForce: 300 });
      const w = run(new CpuWorld(s, NO_GRAVITY), 1);
      expect(w.isSpringBroken(0)).toBe(true);
      near(vel(w, 1), [-300 * h, 0, 0], 0.03);
    });
  }
});

describe('springs, ropes and rods', () => {
  const hang = (extra: Parameters<typeof addSpring>[4], y = -1, rest = 1): SceneDesc => {
    const s = emptyScene();
    addBody(s, { motion: 'static' });
    addBody(s, { pos: [0, y, 0], mass: 2 });
    addSpring(s, 0, 1, rest, extra);
    return s;
  };
  it('stretches a spring by m g / k and oscillates at sqrt(k / m)', () => {
    const w = new CpuWorld(hang({ stiffness: 200, damping: 4 }), { iterations: 10 });
    run(w, 900);
    expect(pos(w, 1)[1]).toBeCloseTo(-1 - (2 * 9.81) / 200, 5);
    const free = new CpuWorld(hang({ stiffness: 200 }), { iterations: 10 });
    const crossings: number[] = [];
    let before = vel(free, 1)[1];
    run(free, 300, (i) => {
      const v = vel(free, 1)[1];
      if (before > 0 && v <= 0) crossings.push(i);
      before = v;
    });
    const period = (crossings[crossings.length - 1] - crossings[0]) / (crossings.length - 1) / 60;
    expect(period).toBeGreaterThan(2 * Math.PI * 0.1 * 0.99);
    expect(period).toBeLessThan(2 * Math.PI * 0.1 * 1.04);
  });
  it('keeps a slack rope loose and a taut one at its length', () => {
    const slack = new CpuWorld(hang({ mode: 'rope' }, -0.2));
    run(slack, 5);
    expect(vel(slack, 1)[1]).toBeCloseTo((-9.81 * 5) / 60, 6);
    const w = run(slack, 295);
    expect(pos(w, 1)[1]).toBeCloseTo(-1, 3);
    expect(rows(w, 'spring')[0].lambda).toBeCloseTo(2 * 9.81, 1);
    // A rope does not push.
    const above = run(new CpuWorld(hang({ mode: 'rope' }, 0.5)), 10);
    expect(vel(above, 1)[1]).toBeCloseTo((-9.81 * 10) / 60, 6);
  });
  it('makes a rod push and pull', () => {
    for (const y of [-1, 1]) {
      const s = hang({ mode: 'rod' }, y);
      const w = run(new CpuWorld(s), 200);
      expect(pos(w, 1)[1]).toBeCloseTo(y, 3);
      expect(rows(w, 'spring')[0].lambda).toBeCloseTo(-y * 2 * 9.81, 1);
    }
  });
  it('breaks a spring at its limit', () => {
    const w = run(new CpuWorld(hang({ mode: 'rope', breakForce: 15 })), 60);
    expect(w.isSpringBroken(0)).toBe(true);
    expect(pos(w, 1)[1]).toBeLessThan(-3);
  });
});

describe('tetrahedra', () => {
  /** A bar of 4 x 1 x 1 cubes of 0.25 m, five tets each, 1 kg per vertex. */
  function bar(mu: number, lambda: number, damping: number): { scene: SceneDesc; at: (x: number, y: number, z: number) => number } {
    const scene = emptyScene();
    const at = (x: number, y: number, z: number): number => 4 * x + 2 * y + z;
    for (let x = 0; x <= 4; x++) for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) addBody(scene, { pos: [x / 4, y / 4, z / 4], mass: 1 });
    for (let x = 0; x < 4; x++) {
      const v = (i: number, j: number, k: number): number => at(x + (x % 2 ? 1 - i : i), j, k);
      const corners = [[0, 0, 0], [1, 1, 0], [1, 0, 1], [0, 1, 1]] as const;
      const centre = corners.map(([i, j, k]) => v(i, j, k)) as [number, number, number, number];
      addTet(scene, centre, mu, lambda, damping);
      for (const [i, j, k] of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1]] as const) {
        const others = corners.filter(([a, b, c]) => Math.abs(a - i) + Math.abs(b - j) + Math.abs(c - k) === 1).map(([a, b, c]) => v(a, b, c));
        addTet(scene, [v(i, j, k), others[0], others[1], others[2]], mu, lambda, damping);
      }
    }
    return { scene, at };
  }
  it('rests in its original shape, from the first step on', () => {
    const { scene } = bar(1e4, 4e4, 0);
    const w = new CpuWorld(scene, { ...NO_GRAVITY, iterations: 5 });
    run(w, 120);
    scene.bodies.forEach((b, i) => near(pos(w, i), b.pos, 1e-9));
  });
  it('returns to rest after being squashed, and keeps its volume under load', () => {
    const { scene, at } = bar(1e4, 4e4, 0.02);
    for (const b of scene.bodies) b.pos[1] -= 0.125;
    const w = new CpuWorld(scene, { ...NO_GRAVITY, iterations: 10, linearDamping: 0.5 });
    for (let i = 0; i < w.bodies.count; i++) w.bodies.x[3 * i + 1] *= 0.5;
    run(w, 600);
    const [a, b] = [pos(w, at(0, 0, 0)), pos(w, at(0, 1, 0))];
    expect(V.distance(a, b)).toBeCloseTo(0.25, 3);
    expect(V.distance(a, pos(w, at(4, 0, 0)))).toBeCloseTo(1, 2);
  });
  it('sags as a soft cantilever and settles', () => {
    const { scene, at } = bar(1e5, 4e5, 0.02);
    for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) scene.bodies[at(0, y, z)].motion = 'static';
    const sag = (iterations: number): number => {
      const w = run(new CpuWorld(scene, { iterations }), 600);
      let v = 0;
      for (const x of w.bodies.v) v = Math.max(v, Math.abs(x));
      expect(v).toBeLessThan(0.02);
      return -pos(w, at(4, 0, 0))[1];
    };
    const reference = sag(200);
    expect(reference).toBeGreaterThan(0.01);
    expect(sag(10) / reference).toBeGreaterThan(0.95);
    expect(sag(10) / reference).toBeLessThan(1.05);
  });
  it('recovers from being turned inside out', () => {
    const s = emptyScene();
    for (const p of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) addBody(s, { pos: p, mass: 1 });
    addTet(s, [0, 1, 2, 3], 1e3, 4e3, 0.05);
    const w = new CpuWorld(s, { ...NO_GRAVITY, iterations: 20 });
    w.bodies.x[11] = -0.5;
    run(w, 600);
    expect(rows(w, 'tet')[0].error).toBeCloseTo(0, 2);
  });
});

describe('bodies driven from outside', () => {
  it('carries a box on a moving kinematic platform', () => {
    const s = emptyScene();
    addBox(s, [0, 0, 0], [3, 0.1, 3], 1, { motion: 'kinematic', linVel: [1, 0.5, 0] });
    addBox(s, [0, 0.598, 0], [0.5, 0.5, 0.5], 5, { linVel: [1, 0.5, 0] });
    const w = run(new CpuWorld(s), 120);
    near(pos(w, 0), [2, 1, 0], 1e-9);
    near(pos(w, 1), [2, 1.598, 0], 5e-3);
  });
  it('turns a rider on a turntable', () => {
    const s = emptyScene();
    addBox(s, [0, 0, 0], [3, 0.1, 3], 1, { motion: 'kinematic', angVel: [0, 1, 0] });
    addBox(s, [1, 0.598, 0], [0.4, 0.5, 0.4], 5, { linVel: [0, 0, -1], angVel: [0, 1, 0] });
    const w = run(new CpuWorld(s), 60);
    near(pos(w, 1), [Math.cos(1), 0.598, -Math.sin(1)], 0.02);
  });
  it('drags a grabbed point to its target with a bounded force', () => {
    const s = emptyScene();
    addBody(s, { mass: 5, inertia: boxInertia(5, [0.5, 0.5, 0.5]) });
    const w = new CpuWorld(s);
    w.grab(0, [0.5, 0.5, 0], [2, 1, 0]);
    let fastest = 0;
    let v = vel(w, 0);
    run(w, 300, () => {
      fastest = Math.max(fastest, V.distance(vel(w, 0), v) * 60);
      v = vel(w, 0);
    });
    const grip = V.add(pos(w, 0), Q.rotate(rot(w, 0), [0.5, 0.5, 0]));
    near(grip, [2, 1 - 9.81 / (2 * Math.PI * 5) ** 2, 0], 0.02);
    expect(fastest).toBeLessThan(410);
    w.releaseGrab();
    run(w, 30);
    expect(vel(w, 0)[1]).toBeLessThan(-4);
  });
  it('rejects scenes it cannot simulate', () => {
    const s = emptyScene();
    addBody(s, { mass: 0 });
    expect(() => new CpuWorld(s)).toThrow(/mass/);
    const t = emptyScene();
    addBody(t, {});
    addJoint(t, 0, 0, [0, 0, 0], [0, 0, 0]);
    expect(() => new CpuWorld(t)).toThrow(/different/);
  });
});

describe('collision filters', () => {
  it('honours families, masks and joints', () => {
    const touching = (a: object, b: object, joint = false): number => {
      const s = emptyScene();
      addCollider(s, addBody(s, {}), { type: 'sphere', radius: 0.5 }, a);
      addCollider(s, addBody(s, { pos: [0.9, 0, 0] }), { type: 'sphere', radius: 0.5 }, b);
      if (joint) addJoint(s, 0, 1, [0.45, 0, 0], [-0.45, 0, 0]);
      const w = run(new CpuWorld(s, { iterations: 1 }), 1);
      return w.contacts.count;
    };
    expect(touching({}, {})).toBe(1);
    expect(touching({ family: 2 }, { family: 2 })).toBe(0);
    expect(touching({ family: 2 }, { family: 3 })).toBe(1);
    expect(touching({ group: 2 }, { mask: 1 })).toBe(0);
    expect(touching({}, {}, true)).toBe(0);
  });
  it('stops a fast ball at a thin wall', () => {
    const s = emptyScene();
    addGround(s);
    addBox(s, [5, 1, 0], [0.02, 1, 1], 1, { motion: 'static' });
    addSphere(s, [0, 1, 0], 0.1, 1, { linVel: [200, 0, 0] });
    const w = run(new CpuWorld(s), 60);
    expect(pos(w, 2)[0]).toBeLessThan(5);
  });
});

// A joint to a fixed body has its anchor there, in coordinates that only say where the scene was put.
describe('a scene that is moved as a whole', () => {
  for (const kind of ['fixed', 'hinge', 'free'] as const) {
    it(`behaves the same, ${kind} joints`, () => {
      const build = (at: Vec3): SceneDesc => {
        const s = emptyScene();
        let previous = addBody(s, { motion: 'static' });
        for (let i = 0; i < 3; i++) {
          const next = addBox(s, V.add(at, [0.3 * i + 0.15, 0, 0]), [0.15, 0.05, 0.1], 3);
          addJoint(s, previous, next, i === 0 ? at : [0.15, 0, 0], [-0.15, 0, 0], { angular: { type: kind }, frameA: [0, 0, 0, 1], frameB: [0, 0, 0, 1] });
          previous = next;
        }
        return s;
      };
      const at: Vec3 = [40, 7, -20];
      const [here, there] = [run(new CpuWorld(build([0, 0, 0])), 60), run(new CpuWorld(build(at)), 60)];
      for (let i = 1; i <= 3; i++) near(V.sub(pos(there, i), at), pos(here, i), 1e-10);
    });
  }
});
