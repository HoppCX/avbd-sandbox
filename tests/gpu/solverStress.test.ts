import { afterEach, expect, test } from 'vitest';
import { PARAMS } from '../../src/gpu/layout.ts';
import { rotate } from '../../src/math/quat.ts';
import type { SolverParams, Vec3 } from '../../src/scene/types.ts';
import { deviceErrors } from './helpers.ts';
import { body, boxInertia, fixed, joint, particle, Rig, spring, type Snapshot } from './solverRig.ts';

afterEach(() => expect(deviceErrors).toEqual([]));

const norm = (v: readonly number[]): number => Math.hypot(...v);

test('a 50,000 : 1 chain takes the jerk of a thrown ball and then hangs, short and calm, in f32', async () => {
  const links = 10, half = 0.25, heavy = 50_000;
  const bodies = [
    fixed(),
    ...Array.from({ length: links }, (_, i) => body({ pos: [0, -half * (2 * i + 1), 0], mass: 1, inertia: boxInertia(1, [0.05, half, 0.05]) })),
    body({ pos: [0, -half * 2 * links - 1, 0], linVel: [2, 0, 0], mass: heavy, inertia: [0.4 * heavy, 0.4 * heavy, 0.4 * heavy] }),
  ];
  const joints = bodies.slice(1).map((_, i) => joint(i, i + 1, {
    anchorA: i === 0 ? [0, 0, 0] : [0, -half, 0], anchorB: i === links ? [0, 1, 0] : [0, half, 0],
  }));
  const rig = await Rig.create({ bodies, joints });
  const length = 2 * half * links + 1, speed = 2;
  // Height v^2 / 2g is all that the throw can buy: 1.55 m to the side.
  const reach = Math.sqrt(length ** 2 - (length - speed ** 2 / (2 * 9.81)) ** 2);
  const watch = async (chunks: number, steps: number): Promise<{ stretch: number; spin: number; side: number }> => {
    const worst = { stretch: 0, spin: 0, side: 0 };
    for (let k = 0; k < chunks; k++) {
      rig.step(steps);
      const s = await rig.read();
      const ball = s.pos(links + 1);
      worst.stretch = Math.max(worst.stretch, Math.abs(norm(ball) / length - 1));
      worst.side = Math.max(worst.side, Math.abs(ball[0]));
      for (let i = 1; i < bodies.length; i++) worst.spin = Math.max(worst.spin, norm(s.ang(i)));
    }
    return worst;
  };
  // The ball is thrown while the links stand still, so the first half second starts with a jerk from the top link to the bottom one.
  const jerk = await watch(15, 2);
  expect(jerk.stretch).toBeLessThan(0.005);
  expect(jerk.spin).toBeLessThan(6);
  // After that it is a pendulum. Until here is a tenth of its period, so the largest swing is still to come.
  const hang = await watch(21, 10);
  expect(hang.stretch).toBeLessThan(0.002);
  expect(hang.spin).toBeLessThan(2);
  expect(hang.side).toBeGreaterThan(0.8 * reach);
  expect(hang.side).toBeLessThan(1.01 * reach);
  rig.destroy();
});

/** Particles on a square net, pinned at two corners. */
async function net(params: Partial<SolverParams>, colorLimit?: number): Promise<Snapshot> {
  const n = 6, at = (x: number, y: number): number => x + n * y;
  const bodies = Array.from({ length: n * n }, (_, i) => particle([(i % n) * 0.2, 0, Math.floor(i / n) * 0.2], 0.05));
  for (const pin of [at(0, 0), at(n - 1, 0)]) bodies[pin]!.motion = 'static';
  const springs = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (x + 1 < n) springs.push(spring(at(x, y), at(x + 1, y), { rest: 0.2, stiffness: 500, damping: 0.5 }));
    if (y + 1 < n) springs.push(spring(at(x, y), at(x, y + 1), { rest: 0.2, stiffness: 500, damping: 0.5 }));
  }
  const rig = await Rig.create({ bodies, springs, params });
  if (colorLimit !== undefined) rig.setLimit(colorLimit);
  rig.step(180);
  const s = await rig.read();
  rig.destroy();
  return s;
}

test('Jacobi bucket: a net solved without any colours still hangs like the coloured one', async () => {
  const coloured = await net({});
  const jacobi = await net({ iterations: 20 }, 0);
  for (let i = 0; i < 36; i++) {
    expect(jacobi.info[4 * i + 2]).toBe(i === 0 || i === 5 ? -1 : 31);
    expect(norm(jacobi.pos(i).map((x, c) => x - coloured.pos(i)[c]!))).toBeLessThan(0.05);
  }
});

test('plain VBD agrees for soft springs and stretches hard joints by m g / k', async () => {
  const coloured = await net({});
  const vbd = await net({ method: 'vbd', iterations: 20 });
  for (let i = 0; i < 36; i++) expect(norm(vbd.pos(i).map((x, c) => x - coloured.pos(i)[c]!))).toBeLessThan(0.05);

  const rig = await Rig.create({
    bodies: [fixed(), body({ pos: [0, -1, 0], mass: 10 })], joints: [joint(0, 1, { anchorB: [0, 1, 0] })],
    params: { method: 'vbd', vbdStiffness: 1e4 },
  });
  rig.step(240);
  const s = await rig.read();
  expect(-1 - s.pos(1)[1]).toBeCloseTo((10 * 9.81) / 1e4, 4);
  // No multiplier is at work, but the measured force is still reported.
  expect(s.jointF(0, 'lamLin', 1)).toBeCloseTo(98.1, 0);
  rig.destroy();
});

test('the mouse spring pulls the grabbed point to its target with bounded force', async () => {
  const rig = await Rig.create({ bodies: [body({ mass: 2, inertia: boxInertia(2, [0.25, 0.25, 0.25]) }), body({ mass: 1000, pos: [5, 0, 0], inertia: [100, 100, 100] })] });
  const { f, u } = rig.buffers.paramWords;
  const anchor: Vec3 = [0.2, 0.2, 0], target: Vec3 = [1, 1, 0.5];
  const grab = (index: number): void => {
    u[PARAMS.grabBody] = index;
    f[PARAMS.grabStiffness] = 2000;
    f[PARAMS.grabDamping] = 120;
    f[PARAMS.grabMaxForce] = 500;
    f.set(anchor, PARAMS.grabAnchor);
    f.set(target, PARAMS.grabTarget);
    rig.buffers.uploadParams();
  };
  grab(0);
  rig.step(400);
  let s = await rig.read();
  const point = rotate(s.rot(0), anchor).map((r, k) => r + s.pos(0)[k]!);
  expect(point[0]).toBeCloseTo(target[0], 2);
  expect(target[1] - point[1]!).toBeCloseTo((2 * 9.81) / 2000, 2);
  expect(point[2]).toBeCloseTo(target[2], 2);
  // 500 N cannot lift a tonne: it falls almost freely, slowed by at most F / m.
  const before = s.lin(1)[1];
  grab(1);
  rig.step(30);
  s = await rig.read();
  const change = (s.lin(1)[1] - before) / 0.5;
  expect(change).toBeGreaterThan(-9.81);
  expect(change).toBeLessThan(-9.81 + 0.51);
  rig.destroy();
});
