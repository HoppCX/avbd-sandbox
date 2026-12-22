import { afterEach, expect, test } from 'vitest';
import type { Quat, Vec3 } from '../../src/scene/types.ts';
import { fromAxisAngle, rotate, rotateInv } from '../../src/math/quat.ts';
import { deviceErrors } from './helpers.ts';
import { body, boxInertia, fixed, joint, particle, Rig } from './solverRig.ts';

afterEach(() => expect(deviceErrors).toEqual([]));

const norm = (v: readonly number[]): number => Math.hypot(...v);

test('free fall follows implicit Euler, with gravity scale and linear damping', async () => {
  const damped = 0.5, n = 60, h = 1 / 60, g = 9.81;
  const rig = await Rig.create({
    bodies: [body({ linVel: [2, 3, 0], pos: [0, 10, 0] }), body({ gravityScale: 0, pos: [5, 0, 0] }), body({ gravityScale: -1, pos: [9, 0, 0] })],
  });
  rig.step(n);
  let s = await rig.read();
  expect(s.pos(0)[0]).toBeCloseTo(2, 3);
  expect(s.pos(0)[1]).toBeCloseTo(10 + 3 - (g * h * h * n * (n + 1)) / 2, 2);
  expect(s.lin(0)[1]).toBeCloseTo(3 - g, 2);
  expect(s.pos(1)).toEqual([5, 0, 0]);
  expect(s.lin(2)[1]).toBeCloseTo(g, 2);
  expect(s.info[0]).toBeCloseTo(norm(s.lin(0)), 5);
  rig.setParams({ gravity: [0, 0, 0], linearDamping: damped });
  rig.step(n);
  s = await rig.read();
  expect(s.lin(0)[0]).toBeCloseTo(2 * (1 + damped * h) ** -n, 2);
  rig.destroy();
});

test('fast spin about a principal axis is neither lost nor warped', async () => {
  const w = 40; // 0.67 rad per step: the small-angle forms of Eq. 20 and 21 would lose 5 % of it every step
  const rig = await Rig.create({ bodies: [body({ angVel: [0, w, 0], gravityScale: 0 })] });
  rig.step(60);
  const s = await rig.read();
  expect(s.ang(0)[1]).toBeCloseTo(w, 1);
  const expected = fromAxisAngle([0, 1, 0], w);
  const got = s.rot(0);
  const alignment = Math.abs(got.reduce((sum, x, i) => sum + x * expected[i]!, 0));
  expect(alignment).toBeGreaterThan(0.9995);
  rig.destroy();
});

test('an asymmetric body tumbles while its angular momentum stays put', async () => {
  const inertia: Vec3 = [1, 2, 3.2];
  // Nearly the intermediate axis: the Dzhanibekov flip has to appear.
  const rig = await Rig.create({ bodies: [body({ inertia, angVel: [0.05, 6, 0], gravityScale: 0 })], params: { substeps: 4 } });
  const momentum = (q: Quat, w: Vec3): Vec3 => rotate(q, rotateInv(q, w).map((x, i) => x * inertia[i]!) as Vec3);
  const energy = (q: Quat, w: Vec3): number => rotateInv(q, w).reduce((e, x, i) => e + 0.5 * inertia[i]! * x * x, 0);
  let s = await rig.read();
  const l0 = momentum(s.rot(0), s.ang(0)), e0 = energy(s.rot(0), s.ang(0));
  let flipped = false;
  for (let k = 0; k < 12; k++) {
    rig.step(15);
    s = await rig.read();
    const l = momentum(s.rot(0), s.ang(0));
    expect(norm(l.map((x, i) => x - l0[i]!)) / norm(l0)).toBeLessThan(0.05);
    expect(energy(s.rot(0), s.ang(0)) / e0).toBeGreaterThan(0.97);
    expect(energy(s.rot(0), s.ang(0)) / e0).toBeLessThan(1.01);
    if (rotateInv(s.rot(0), s.ang(0))[1] < -4) flipped = true;
  }
  expect(flipped).toBe(true);
  rig.destroy();
});

test('kinematic bodies follow their velocity and drag what hangs on them', async () => {
  const rig = await Rig.create({
    bodies: [body({ motion: 'kinematic', linVel: [1, 0, 0], angVel: [0, 2, 0] }), body({ pos: [0, -0.5, 0] })],
    joints: [joint(0, 1, { anchorB: [0, 0.5, 0], angular: { type: 'fixed' } })],
  });
  rig.step(120);
  const s = await rig.read();
  expect(s.pos(0)[0]).toBeCloseTo(2, 3);
  expect(s.lin(0)).toEqual([1, 0, 0]);
  expect(norm(s.pos(1).map((x, i) => x - s.pos(0)[i]! - [0, -0.5, 0][i]!))).toBeLessThan(0.01);
  expect(s.ang(1)[1]).toBeCloseTo(2, 1);
  rig.destroy();
});

test('a pendulum keeps its length and swings with the analytic period', async () => {
  // Rod pendulum on a ball joint; period 2 pi sqrt(I_pivot / (m g l)), small amplitude.
  const l = 1, inertia = boxInertia(1, [0.05, 0.5, 0.05]);
  const angle = 0.1;
  const rig = await Rig.create({
    bodies: [fixed(), body({ pos: [l * Math.sin(angle), -l * Math.cos(angle), 0], rot: fromAxisAngle([0, 0, 1], angle), inertia })],
    joints: [joint(0, 1, { anchorB: [0, l, 0] })],
    params: { substeps: 4 },
  });
  const period = 2 * Math.PI * Math.sqrt((inertia[2] + l * l) / (9.81 * l));
  const crossings: number[] = [];
  let before = (await rig.read()).pos(1)[0];
  for (let tick = 1; crossings.length < 3 && tick < 300; tick++) {
    rig.step();
    const s = await rig.read();
    const x = s.pos(1)[0];
    if (x * before < 0) crossings.push(tick - x / (x - before));
    before = x;
    const anchor = rotate(s.rot(1), [0, l, 0]).map((r, i) => r + s.pos(1)[i]!);
    expect(norm(anchor)).toBeLessThan(2e-3);
  }
  expect((crossings[2]! - crossings[0]!) / 60 / period).toBeCloseTo(1, 1.7);
  rig.destroy();
});

test('particles on rods swing without stretching', async () => {
  const rig = await Rig.create({
    bodies: [fixed(), particle([1, 0, 0]), particle([2, 0, 0])],
    joints: [],
    springs: [0, 1].map((i) => ({
      bodyA: i, bodyB: i + 1, anchorA: [0, 0, 0], anchorB: [0, 0, 0], rest: 1, mode: 'rod', stiffness: 0, damping: 0, breakForce: Infinity, radius: 0, material: 0,
    })),
  });
  let lowest = 0;
  for (let k = 0; k < 20; k++) {
    rig.step(6);
    const s = await rig.read();
    expect(norm(s.pos(1))).toBeCloseTo(1, 1);
    expect(norm(s.pos(2).map((x, i) => x - s.pos(1)[i]!))).toBeCloseTo(1, 1);
    lowest = Math.min(lowest, s.pos(2)[1]);
  }
  expect(lowest).toBeLessThan(-1.7);
  rig.destroy();
});
