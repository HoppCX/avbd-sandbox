import { afterEach, expect, test } from 'vitest';
import { JF, SF } from '../../src/gpu/layout.ts';
import { conj, fromAxisAngle, mul, rotate, toRotationVector } from '../../src/math/quat.ts';
import type { Quat, Vec3 } from '../../src/scene/types.ts';
import { deviceErrors } from './helpers.ts';
import { body, boxInertia, fixed, joint, particle, Rig, spring, type Snapshot } from './solverRig.ts';

afterEach(() => expect(deviceErrors).toEqual([]));

const norm = (v: readonly number[]): number => Math.hypot(...v);
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const anchor = (s: Snapshot, i: number, r: Vec3): Vec3 => rotate(s.rot(i), r).map((x, k) => x + s.pos(i)[k]!) as Vec3;
const relative = (s: Snapshot, a: number, b: number): Vec3 => toRotationVector(mul(conj(s.rot(a)), s.rot(b)));
const Z_AXIS: Quat = fromAxisAngle([0, 1, 0], -Math.PI / 2); // joint x axis along world z

test('a weld holds a cantilever', async () => {
  const rig = await Rig.create({
    bodies: [fixed(), body({ pos: [1, 0, 0] })],
    joints: [joint(0, 1, { anchorA: [0.5, 0, 0], anchorB: [-0.5, 0, 0], angular: { type: 'fixed' } })],
  });
  rig.step(120);
  const s = await rig.read();
  expect(norm(sub(s.pos(1), [1, 0, 0]))).toBeLessThan(2e-3);
  expect(norm(relative(s, 0, 1))).toBeLessThan(2e-3);
  expect(norm(s.lin(1))).toBeLessThan(1e-2);
  // The multipliers are the reactions: weight, and weight times the lever arm.
  expect(norm([0, 1, 2].map((k) => s.jointF(0, 'lamLin', k)))).toBeCloseTo(9.81, 1);
  expect(norm([0, 1, 2].map((k) => s.jointF(0, 'lamAng', k)))).toBeCloseTo(4.905, 1);
  expect(s.info[1 * 4 + 1]).toBeCloseTo(1, 1);
  rig.destroy();
});

test('a hinge turns about its axis only', async () => {
  const rig = await Rig.create({
    bodies: [fixed(), body({ pos: [0.5, 0, 0], angVel: [0, 0, 0], inertia: [0.02, 0.05, 0.09] })],
    joints: [joint(0, 1, { anchorB: [-0.5, 0, 0], frameA: Z_AXIS, frameB: Z_AXIS, angular: { type: 'hinge' } })],
  });
  let swept = 0;
  for (let k = 0; k < 20; k++) {
    rig.step(5);
    const s = await rig.read();
    const r = relative(s, 0, 1);
    expect(Math.abs(r[0]) + Math.abs(r[1])).toBeLessThan(5e-3);
    expect(norm(anchor(s, 1, [-0.5, 0, 0]))).toBeLessThan(5e-3);
    swept = Math.max(swept, Math.abs(r[2]));
  }
  expect(swept).toBeGreaterThan(2);
  rig.destroy();
});

test.each([[-1, 0.4], [-0.6, 1]] as const)('hinge limits [%f, %f] stop a falling door on either side', async (lo, hi) => {
  // Two doors, mirrored: gravity turns one to its upper limit and the other to its lower one.
  const rig = await Rig.create({
    bodies: [fixed(), body({ pos: [0.5, 0, 0] }), body({ pos: [-0.5, 0, 0] })],
    joints: [
      joint(0, 1, { anchorB: [-0.5, 0, 0], frameA: Z_AXIS, frameB: Z_AXIS, angular: { type: 'hinge', limit: [lo, hi] } }),
      joint(0, 2, { anchorB: [0.5, 0, 0], frameA: Z_AXIS, frameB: Z_AXIS, angular: { type: 'hinge', limit: [lo, hi] } }),
    ],
  });
  rig.step(240);
  const s = await rig.read();
  expect(relative(s, 0, 1)[2]).toBeCloseTo(lo, 1.7);
  expect(relative(s, 0, 2)[2]).toBeCloseTo(hi, 1.7);
  rig.destroy();
});

test('a motor reaches its speed, and stalls against more than its torque', async () => {
  const wheel = (gravityScale: number, pos: Vec3) => body({ pos, gravityScale, inertia: [0.1, 0.1, 0.1] });
  const motor = (speed: number, maxTorque: number) => ({ type: 'hinge' as const, motor: { speed, maxTorque } });
  const rig = await Rig.create({
    bodies: [fixed(), wheel(0, [0, 0, 0]), wheel(0, [0, 0, 0]), wheel(1, [0.5, -0.01, 0])],
    joints: [
      joint(0, 1, { frameA: Z_AXIS, frameB: Z_AXIS, angular: motor(3, 100) }),
      joint(0, 2, { frameA: Z_AXIS, frameB: Z_AXIS, angular: motor(-20, 0.5) }),
      // Weight torque 4.9 N m against 2 N m: the arm must sink.
      joint(0, 3, { anchorB: [-0.5, 0, 0], frameA: Z_AXIS, frameB: Z_AXIS, angular: motor(5, 2) }),
    ],
  });
  rig.step(30);
  let s = await rig.read();
  expect(s.ang(1)[2]).toBeCloseTo(3, 1);
  expect(s.ang(3)[2]).toBeLessThan(0);
  // Limited torque: w = T t / I.
  expect(s.ang(2)[2]).toBeCloseTo(-2.5, 1);
  expect(s.jointF(1, 'lamAng', 3)).toBeCloseTo(0.5, 2);
  rig.step(300);
  s = await rig.read();
  expect(s.ang(1)[2]).toBeCloseTo(3, 1);
  expect(s.ang(2)[2]).toBeCloseTo(-20, 0);
  rig.destroy();
});

test('a slider runs along its axis until the travel limit', async () => {
  const down = fromAxisAngle([0, 0, 1], -Math.PI / 2); // joint x axis along world -y
  const rig = await Rig.create({
    bodies: [fixed(), body(), body()],
    joints: [
      joint(0, 1, { frameA: down, frameB: down, linear: [false, true, true], angular: { type: 'fixed' } }),
      joint(0, 2, { frameA: down, frameB: down, linear: [false, true, true], sliderLimit: [-0.5, 1], angular: { type: 'fixed' } }),
    ],
  });
  rig.step(30);
  let s = await rig.read();
  expect(s.pos(1)[1]).toBeCloseTo((-9.81 * 0.5 * 30 * 31) / 3600, 2);
  rig.step(120);
  s = await rig.read();
  expect(s.pos(2)[1]).toBeCloseTo(-1, 2);
  expect(Math.abs(s.pos(1)[0]) + Math.abs(s.pos(1)[2]) + norm(relative(s, 0, 1))).toBeLessThan(1e-3);
  rig.destroy();
});

test('a cone joint limits swing and twist', async () => {
  const swing = 0.5;
  const x = fromAxisAngle([0, 0, 1], -Math.PI / 2); // twist axis pointing down
  const limb = (angVel: Vec3) => body({ pos: [0, -0.5, 0], angVel, inertia: boxInertia(1, [0.1, 0.5, 0.1]) });
  const cone = (b: number) => joint(0, b, { anchorB: [0, 0.5, 0], frameA: x, frameB: x, angular: { type: 'cone', swing, twist: [-0.3, 0.2] } });
  const rig = await Rig.create({ bodies: [fixed(), limb([8, 0, 3]), limb([0, 5, 0]), limb([0, -5, 0])], joints: [cone(1), cone(2), cone(3)] });
  let widest = 0;
  for (let k = 0; k < 40; k++) {
    rig.step(2);
    const s = await rig.read();
    widest = Math.max(widest, Math.acos(-rotate(s.rot(1), [0, -1, 0])[1]));
    if (k < 10) continue;
    // Twist about world -y: body 2 turns negative, body 3 positive.
    expect(-relative(s, 0, 2)[1]).toBeGreaterThan(-0.35);
    expect(-relative(s, 0, 3)[1]).toBeLessThan(0.25);
  }
  expect(widest).toBeGreaterThan(swing - 0.05);
  expect(widest).toBeLessThan(swing + 0.12);
  rig.destroy();
});

test('joints break above their limit and only then', async () => {
  const hang = (breakForce: number, b: number) => joint(0, b, { anchorB: [0, 1, 0], breakForce });
  const rig = await Rig.create({
    bodies: [fixed(), body({ pos: [0, -1, 0] }), body({ pos: [0, -1, 0] }), particle([0, -1, 0]), particle([3, -1, 0]), fixed([3, 0, 0])],
    joints: [hang(9, 1), hang(11, 2)],
    springs: [spring(0, 3, { mode: 'rope', breakForce: 9 }), spring(5, 4, { mode: 'rope', breakForce: 11 })],
  });
  rig.step(60);
  const s = await rig.read();
  expect(s.jointFlags(0) & JF.BROKEN).toBe(JF.BROKEN);
  expect(s.jointFlags(1) & JF.BROKEN).toBe(0);
  expect(s.jointF(1, 'peak')).toBeCloseTo(9.81 / 11, 1);
  expect(s.pos(1)[1]).toBeLessThan(-3);
  expect(s.pos(2)[1]).toBeCloseTo(-1, 2);
  expect(s.springFlags(0) & SF.BROKEN).toBe(SF.BROKEN);
  expect(s.springFlags(1) & SF.BROKEN).toBe(0);
  expect(s.pos(4)[1]).toBeCloseTo(-1, 2);
  rig.destroy();
});

// In the step in which it breaks a link may pass on its strength times the length of the step, and not whatever would hold the other side.
test('a link passes on no more than what breaks it', async () => {
  const h = 1 / 60;
  const heavy = (over: Parameters<typeof body>[0]) => body({ mass: 1000, inertia: [100, 100, 100], ...over });
  const light = (pos: Vec3) => body({ pos, inertia: [0.1, 0.1, 0.1] });
  const rig = await Rig.create({
    bodies: [
      heavy({ linVel: [18, 0, 24] }), light([1, 0, 0]), heavy({ angVel: [0, 12, 16] }), light([0, 0, 0]),
      heavy({ linVel: [-30, 0, 0] }), particle([1, 0, 0]), heavy({ linVel: [-30, 0, 0] }), particle([1, 0, 0]),
    ],
    joints: [joint(0, 1, { anchorA: [1, 0, 0], breakForce: 600 }), joint(2, 3, { angular: { type: 'fixed' }, breakTorque: 30 })],
    springs: [spring(4, 5, { mode: 'rope', breakForce: 300 }), spring(6, 7, { stiffness: 1e5, breakForce: 300 })],
    params: { gravity: [0, 0, 0] },
  });
  rig.step(1);
  const s = await rig.read();
  for (const i of [0, 1]) expect(s.jointFlags(i) & JF.BROKEN).toBe(JF.BROKEN);
  for (const i of [0, 1]) expect(s.springFlags(i) & SF.BROKEN).toBe(SF.BROKEN);
  expect(norm(s.lin(1))).toBeCloseTo(600 * h, 1);   // it leans towards the axis along which the joint is stiffer
  expect(norm(sub(s.ang(3), [0, (0.6 * 30 * h) / 0.1, (0.8 * 30 * h) / 0.1]))).toBeLessThan(0.05);
  for (const i of [5, 7]) expect(norm(sub(s.lin(i), [-300 * h, 0, 0]))).toBeLessThan(0.03);
  rig.destroy();
});

test('static spring extension is m g / k, and a slack rope does nothing', async () => {
  const m = 2, k = 400;
  const rig = await Rig.create({
    bodies: [fixed(), particle([0, -1, 0], m), fixed([5, 0, 0]), particle([5, -0.3, 0]), fixed([9, 0, 0]), body({ pos: [9, -1, 0] })],
    springs: [
      spring(0, 1, { stiffness: k, damping: 20 }), spring(2, 3, { mode: 'rope' }),
      spring(4, 5, { stiffness: 40000, damping: 100, rest: 0.75, anchorB: [0.1, 0.25, 0] }),
    ],
  });
  rig.step(20);
  let s = await rig.read();
  expect(s.pos(3)[1]).toBeCloseTo(-0.3 - (9.81 * 0.5 * 20 * 21) / 3600, 3);
  expect(s.springF(1, 'load')).toBe(0);
  rig.step(600);
  s = await rig.read();
  expect(-1 - s.pos(1)[1]).toBeCloseTo((m * 9.81) / k, 3);
  expect(s.springF(0, 'load')).toBeCloseTo(m * 9.81, 1);
  expect(s.pos(3)[1]).toBeCloseTo(-1, 2);
  expect(s.springF(2, 'load')).toBeCloseTo(9.81, 1);
  rig.destroy();
});
