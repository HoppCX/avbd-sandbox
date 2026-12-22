import { afterEach, expect, test } from 'vitest';
import { rotate } from '../../src/math/quat.ts';
import type { SolverParams, Vec3 } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import { deviceErrors } from './helpers.ts';
import { body, boxInertia, fixed, Rig, type ContactInput, type ManifoldInput, type Snapshot } from './solverRig.ts';

afterEach(() => expect(deviceErrors).toEqual([]));

const G = 9.81;
const HALF: Vec3 = [0.5, 0.25, 0.5];

/**
 * Collision detection for a stack of boxes on the plane y = 0 that never turn far from upright: the four bottom corners of each box
 * against the top of whatever is below. A corner that stuck keeps its partner point, as the narrowphase does (Sec. 3.3).
 */
class Stack {
  private readonly held = new Map<string, Vec3>();
  constructor(private readonly count: number, private readonly friction: [number, number], private readonly slop: number) {}

  manifolds(s: Snapshot): ManifoldInput[] {
    return Array.from({ length: this.count }, (_, k) => {
      const a = k + 1, b = k;
      const top = b === 0 ? 0 : s.pos(b)[1] + HALF[1];
      const contacts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z], c): ContactInput => {
        const rA = rotate(s.rot(a), [x! * HALF[0], -HALF[1], z! * HALF[2]]);
        const pA = s.pos(a).map((p, i) => p + rA[i]!) as Vec3;
        const key = `${k}/${c}`;
        const before = this.held.get(key);
        const local: Vec3 = before && s.sticking(k, c) ? before : [pA[0] - s.pos(b)[0], top - s.pos(b)[1], pA[2] - s.pos(b)[2]];
        this.held.set(key, local);
        // n = -y, so that t = +x and b = +z (basisOf in math.wgsl).
        return { rA, rB: local, c0: [top - pA[1] - this.slop, pA[0] - s.pos(b)[0] - local[0], pA[2] - s.pos(b)[2] - local[2]] };
      });
      return { bodyA: a, bodyB: b, n: [0, -1, 0], friction: this.friction, contacts };
    });
  }
}

/** Gravity as felt on a plane of this slope. Tilting gravity instead of the plane keeps the coordinates simple. */
const tilted = (slope: number): Vec3 => [(G * slope) / Math.hypot(1, slope), -G / Math.hypot(1, slope), 0];

/** A stack that starts at rest, already sunk in by the slop. `slope` may depend on the tick. */
async function run(
  masses: number[], friction: [number, number], slope: number | ((tick: number) => number), ticks: number, params: Partial<SolverParams> = {},
  each?: (s: Snapshot, tick: number) => void,
): Promise<Snapshot> {
  const slopeAt = typeof slope === 'number' ? (): number => slope : slope;
  const rig = await Rig.create({
    bodies: [fixed(), ...masses.map((mass, i) => body({ pos: [0, HALF[1] * (2 * i + 1) - DEFAULT_PARAMS.contactSlop * (i + 1), 0], mass, inertia: boxInertia(mass, HALF) }))],
    params: { gravity: tilted(slopeAt(1)), ...params },
  });
  const stack = new Stack(masses.length, friction, DEFAULT_PARAMS.contactSlop);
  let s = await rig.read();
  for (let tick = 1; tick <= ticks; tick++) {
    rig.setParams({ gravity: tilted(slopeAt(tick)) });
    rig.setManifolds(stack.manifolds(s), tick > 1 ? s : undefined);
    rig.step();
    s = await rig.read();
    each?.(s, tick);
  }
  rig.destroy();
  return s;
}

test('a box rests on the ground and the contacts carry its weight', async () => {
  const s = await run([3], [0.6, 0.5], 0, 90);
  expect(Math.abs(s.pos(1)[1] - HALF[1] + DEFAULT_PARAMS.contactSlop)).toBeLessThan(5e-4);
  expect(Math.hypot(...s.lin(1), ...s.ang(1))).toBeLessThan(2e-3);
  const forces = [0, 1, 2, 3].map((c) => s.contactF(0, c, 'lambdaN'));
  expect(forces.reduce((a, b) => a + b) / (3 * G)).toBeCloseTo(1, 1.7);
  for (const f of forces) expect(f).toBeGreaterThan(0);
  expect([0, 1, 2, 3].every((c) => s.sticking(0, c))).toBe(true);
  expect(s.info[4 + 1]).toBeCloseTo(1, 1);
});

test('a separated contact neither pushes nor brakes', async () => {
  const rig = await Rig.create({ bodies: [fixed(), body({ pos: [0, 10, 0], linVel: [1, 0, 0] })] });
  const far: ContactInput = { rA: [0, 0, 0], rB: [0, 0, 0], c0: [-0.5, 0, 0] };
  rig.setManifolds([{ bodyA: 1, bodyB: 0, n: [0, -1, 0], friction: [1, 1], contacts: [far, far] }]);
  rig.step();
  const s = await rig.read();
  expect(s.lin(1)[0]).toBeCloseTo(1, 5);
  expect(s.lin(1)[1]).toBeCloseTo(-G / 60, 4);
  expect(s.contactF(0, 0, 'lambdaN')).toBe(0);
  rig.destroy();
});

test('a fast body stops at the surface it was about to cross', async () => {
  // Speculative contact: 0.3 m above the ground at 60 m/s, one metre per step.
  const rig = await Rig.create({ bodies: [fixed(), body({ pos: [0, 0.3, 0], linVel: [0, -60, 0] })] });
  rig.setManifolds([{ bodyA: 1, bodyB: 0, n: [0, -1, 0], friction: [0, 0], contacts: [{ rA: [0, 0, 0], rB: [0, 0, 0], c0: [-0.3, 0, 0] }] }]);
  rig.step();
  const s = await rig.read();
  expect(s.pos(1)[1]).toBeGreaterThan(-0.01);
  expect(s.pos(1)[1]).toBeLessThan(0.01);
  rig.destroy();
});

test('friction holds inside the cone', async () => {
  const s = await run([1], [0.6, 0.6], 0.5, 90);
  expect(Math.abs(s.pos(1)[0])).toBeLessThan(2e-3);
  expect(Math.abs(s.lin(1)[0])).toBeLessThan(5e-3);
});

test('static friction holds a settled box above the dynamic limit, dynamic friction does not stop a sliding one', async () => {
  // Tilt slowly to 0.5, between mu_d = 0.3 and mu_s = 0.6; push it over with 0.7; return to 0.5.
  const slope = (tick: number): number => (tick <= 10 ? 0 : tick <= 60 ? (tick - 10) / 100 : tick <= 90 ? 0.5 : tick <= 100 ? 0.7 : 0.5);
  let held = 0, before = 0;
  const s = await run([1], [0.6, 0.3], slope, 130, {}, (now, tick) => {
    if (tick <= 90) held = Math.max(held, Math.abs(now.pos(1)[0]));
    if (tick === 100) before = now.lin(1)[0];
  });
  expect(held).toBeLessThan(2e-3);
  expect(before).toBeGreaterThan(0.1);
  expect(s.sticking(0, 0)).toBe(false);
  expect((s.lin(1)[0] - before) / 0.5).toBeCloseTo((G * (0.5 - 0.3)) / Math.hypot(1, 0.5), 1);
});

test('a box put down on such a slope holds from the first step, before any multiplier exists', async () => {
  const s = await run([1], [0.6, 0.3], 0.5, 60);
  expect(Math.abs(s.pos(1)[0])).toBeLessThan(2e-3);
});

test('friction slides above the cone with the dynamic coefficient', async () => {
  const slope = 0.8, mu = 0.5, ticks = 60;
  const s = await run([1], [0.6, mu], slope, ticks);
  const cos = 1 / Math.hypot(1, slope);
  const expected = G * cos * (slope - mu) * (ticks / 60);
  expect(s.lin(1)[0] / expected).toBeGreaterThan(0.98);
  expect(s.lin(1)[0] / expected).toBeLessThan(1.03);
  expect(s.sticking(0, 0)).toBe(false);
  // The box may tip a little but must stay on the slope.
  expect(Math.abs(s.pos(1)[1] - HALF[1])).toBeLessThan(0.01);
});

test('a heavy box on light ones stands', async () => {
  let sag = 0;
  const s = await run([1, 1, 200], [0.6, 0.5], 0, 120, {}, (now, tick) => { if (tick > 60) sag = Math.max(sag, HALF[1] * 5 - now.pos(3)[1]); });
  // 200 : 1 sinks in while the multipliers build up and recovers at 1 - alpha per step. The f64 reference gives 22.05 mm here.
  expect(Math.abs(sag - 0.02205)).toBeLessThan(5e-4);
  expect(Math.hypot(...s.lin(3))).toBeLessThan(0.01);
  expect(Math.abs(s.pos(3)[0]) + Math.abs(s.pos(3)[2])).toBeLessThan(2e-3);
});

test('post-stabilisation removes a deep overlap without launching the body', async () => {
  const rig = await Rig.create({
    bodies: [fixed(), body({ pos: [0, HALF[1] - 0.1, 0], inertia: boxInertia(1, HALF) })],
    params: { postStabilize: true, gravity: [0, 0, 0] },
  });
  const stack = new Stack(1, [0.5, 0.5], DEFAULT_PARAMS.contactSlop);
  let s = await rig.read();
  let fastest = 0;
  for (let tick = 0; tick < 60; tick++) {
    rig.setManifolds(stack.manifolds(s), tick > 0 ? s : undefined);
    rig.step();
    s = await rig.read();
    fastest = Math.max(fastest, Math.hypot(...s.lin(1)));
  }
  expect(HALF[1] - s.pos(1)[1]).toBeLessThan(5e-3);
  expect(fastest).toBeLessThan(0.02);
  rig.destroy();
});

test('stiffness rescaling and plain VBD also hold a box', async () => {
  // Eq. 14 overshoots in the first steps, when the cone has just opened. The reference creeps by the same 4.9 mm before it holds.
  let settled = 0;
  const rescaled = await run([1], [0.6, 0.6], 0.3, 60, { stiffnessRescaling: true }, (s, tick) => { if (tick === 20) settled = s.pos(1)[0]; });
  expect(Math.abs(settled)).toBeLessThan(7e-3);
  expect(Math.abs(rescaled.pos(1)[0] - settled)).toBeLessThan(5e-4);
  const vbd = await run([1], [0.6, 0.6], 0, 60, { method: 'vbd', vbdStiffness: 1e5 });
  // A penalty contact rests at depth m g / (4 k), and VBD never touches the stiffness.
  expect(HALF[1] - DEFAULT_PARAMS.contactSlop - vbd.pos(1)[1]).toBeCloseTo(G / 4e5, 4);
  expect(vbd.contactF(0, 0, 'kN')).toBe(1e5);
});
