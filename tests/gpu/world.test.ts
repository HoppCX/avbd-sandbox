// The whole engine on scenes with a known outcome, and against the f64 reference.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import * as quat from '../../src/math/quat.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { findScene, defaultOptions } from '../../src/scene/catalog.ts';
import type { SceneDesc, SolverParams, Vec3 } from '../../src/scene/types.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot } from './worldRig.ts';

const build = (id: string, options: Record<string, number> = {}): SceneDesc => {
  const def = findScene(id)!;
  return def.build({ ...defaultOptions(def), ...options });
};
const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dynamic = (scene: SceneDesc): number[] => scene.bodies.flatMap((b, i) => (b.motion === 'dynamic' ? [i] : []));

describe('stability', () => {
  guardDevice();

  it('a stack of ten boxes stands for five seconds without drifting', async () => {
    const b = new SceneBuilder();
    b.ground();
    const boxes = Array.from({ length: 10 }, (_, i) => b.box([0.25, 0.25, 0.25], { at: [0, 0.25 + 0.5 * i, 0] }));
    const world = await makeWorld(b.build());
    await run(world, 300);
    const s = await snapshot(world);
    boxes.forEach((id, i) => {
      expect(distance(s.pos(id), [0, 0.25 + 0.5 * i, 0])).toBeLessThan(0.03);
      expect(s.up(id)).toBeGreaterThan(0.999);
    });
    const stats = await settledStats(world);
    expect(stats.maxPenetration).toBeLessThan(0.006);
    expect(stats.kineticEnergy).toBeLessThan(0.05);
    expect(stats.contacts).toBe(40);
    expect(stats.bodies).toBe(10);
  });

  it('the card tower of Fig. 6 stands until the ball comes, and then does not', async () => {
    const scene = build('cards', { levels: 5 });
    const calm = await makeWorld({ ...scene, update: undefined });
    await run(calm, 330);
    const s = await snapshot(calm);
    const moved = dynamic(scene).map((i) => distance(s.pos(i), scene.bodies[i]!.pos));
    console.log(`cards: largest shift ${(Math.max(...moved) * 1000).toFixed(1)} mm`);
    expect(Math.max(...moved)).toBeLessThan(0.05);
    const world = await makeWorld(scene);
    await run(world, 390); // the ball is thrown at 210
    const after = await snapshot(world);
    const fell = dynamic(scene).filter((i) => distance(after.pos(i), scene.bodies[i]!.pos) > 0.15);
    expect(fell.length).toBeGreaterThan(dynamic(scene).length / 2);
  }, 600_000);

  it('the chain of Fig. 7 does not stretch under a ball 50,000 times heavier than a link', async () => {
    const scene = build('pendulum');
    const world = await makeWorld(scene);
    const pivot = scene.joints[0]!.anchorA;
    const ball = scene.bodies.findIndex((d) => d.mass > 100);
    const length = distance(scene.bodies[ball]!.pos, pivot);
    let stretch = 0, lowest = Infinity;
    for (let k = 0; k < 12; k++) {
      await run(world, 15);
      const at = (await snapshot(world)).pos(ball);
      stretch = Math.max(stretch, distance(at, pivot) / length - 1);
      lowest = Math.min(lowest, at[1]);
    }
    console.log(`pendulum: stretch ${(stretch * 100).toFixed(2)} %`);
    expect(stretch).toBeLessThan(0.04); // the first jerk; it recovers within half a second
    expect(lowest).toBeLessThan(pivot[1] - 0.95 * length); // it did swing through
  });

  it('the wall of Fig. 13 is punched through where it is hit and stands elsewhere', async () => {
    const scene = build('wall');
    const world = await makeWorld(scene);
    await run(world, 12);
    expect((await settledStats(world)).brokenJoints).toBe(0); // the balls are still on their way
    await run(world, 48);
    const { brokenJoints } = await settledStats(world);
    const s = await snapshot(world);
    const bricks = dynamic(scene).filter((i) => scene.bodies[i]!.pos[2] === 0);
    const fallen = (from: number): number => {
      const part = bricks.filter((i) => Math.abs(scene.bodies[i]!.pos[0]) >= from);
      return part.filter((i) => distance(s.pos(i), scene.bodies[i]!.pos) > 0.3).length / part.length;
    };
    console.log(`wall: ${brokenJoints} of ${scene.joints.length} welds broken, ${(100 * fallen(0)).toFixed(1)} % of the bricks moved`);
    expect(brokenJoints).toBeGreaterThan(100);
    expect(brokenJoints).toBeLessThan(600);
    expect(fallen(0)).toBeGreaterThan(0.02);
    expect(fallen(0)).toBeLessThan(0.2);
    expect(fallen(7)).toBeLessThan(0.05); // the metre at either end, sixteen metres apart
  }, 600_000);
});

// The solvers sweep bodies in different orders and in different precision, so trajectories agree in what one can measure from the
// outside, not digit by digit.
describe('agreement with the reference', () => {
  guardDevice();

  const both = async (scene: SceneDesc, params: Partial<SolverParams> = {}) => ({ cpu: new CpuWorld(scene, params), gpu: await makeWorld(scene, params) });

  it('on a leaning pile that has to come to rest', async () => {
    const b = new SceneBuilder();
    b.ground();
    const boxes = Array.from({ length: 6 }, (_, i) => b.box([0.3, 0.15, 0.2], { at: [0.05 * i, 0.16 + 0.32 * i, 0], rot: quat.fromAxisAngle([0, 1, 0], 0.15 * i) }));
    const { cpu, gpu } = await both(b.build());
    for (let i = 0; i < 180; i++) cpu.step();
    await run(gpu, 180);
    const s = await snapshot(gpu);
    for (const id of boxes) expect(distance(s.pos(id), cpu.bodies.position(id))).toBeLessThan(0.03);
    const stats = await settledStats(gpu);
    expect(Math.abs(stats.maxPenetration - cpu.maxPenetration())).toBeLessThan(0.002);
    expect(stats.kineticEnergy).toBeLessThan(0.05);
  });

  it('on the period and the energy of a pendulum', async () => {
    const b = new SceneBuilder();
    const angle = 1;
    const bob = b.sphere(0.1, { at: [2 * Math.sin(angle), 3 - 2 * Math.cos(angle), 0], mass: 5 });
    b.ball(b.anchorBody(), bob, [0, 3, 0]);
    const { cpu, gpu } = await both(b.build(), { angularDamping: 0 });
    for (let k = 0; k < 10; k++) {
      for (let i = 0; i < 15; i++) cpu.step();
      await run(gpu, 15);
      const s = await snapshot(gpu);
      expect(distance(s.pos(bob), cpu.bodies.position(bob))).toBeLessThan(0.02);
      expect(distance(s.pos(bob), [0, 3, 0])).toBeCloseTo(2, 2);
    }
  });

  it('on sliding friction, and both with Coulomb', async () => {
    const b = new SceneBuilder();
    b.ground({ friction: 0.5 });
    const speed = 5;
    const frictions = [0.1, 0.3, 0.6];
    const boxes = frictions.map((friction, i) => b.box([0.25, 0.1, 0.25], { at: [0, 0.1, 2 * i], vel: [speed, 0, 0], friction }));
    const { cpu, gpu } = await both(b.build());
    for (let i = 0; i < 300; i++) cpu.step();
    await run(gpu, 300);
    const s = await snapshot(gpu);
    boxes.forEach((id, i) => {
      const slid = s.pos(id)[0];
      expect(Math.abs(slid - cpu.bodies.position(id)[0])).toBeLessThan(0.02);
      // v^2 / (2 mu g), and implicit Euler stops half a step's travel short of it.
      expect(slid / (speed ** 2 / (2 * 9.81 * Math.sqrt(0.5 * frictions[i]!)))).toBeCloseTo(1, 1);
    });
  });

  it('on how fast a deep penetration is repaired', async () => {
    const b = new SceneBuilder();
    b.ground();
    const depths = [0.005, 0.02, 0.05, 0.12];
    const boxes = depths.map((depth, i) => b.box([0.25, 0.25, 0.25], { at: [i, 0.25 - depth, 0] }));
    const { cpu, gpu } = await both(b.build());
    for (let k = 0; k < 4; k++) {
      for (let i = 0; i < 10; i++) cpu.step();
      await run(gpu, 10);
      const s = await snapshot(gpu);
      for (const id of boxes) expect(Math.abs(s.pos(id)[1] - cpu.bodies.position(id)[1])).toBeLessThan(2e-4);
    }
  });

  it('on the bounce and the final height of a jelly cube', async () => {
    const b = new SceneBuilder();
    b.ground();
    const cube = b.softBox({ center: [0, 0.8, 0], size: [0.8, 0.8, 0.8], cells: [3, 3, 3], density: 300, mu: 2e4, lambda: 8e4, damping: 0.01, radius: 0.03, material: b.material({ color: [1, 0, 0] }) });
    const scene = b.build();
    expect(cube).toBeTruthy();
    const ids = dynamic(scene);
    const { cpu, gpu } = await both(scene);
    const height = (y: (i: number) => number): number => ids.reduce((sum, i) => sum + y(i), 0) / ids.length;
    for (let k = 0; k < 12; k++) {
      for (let i = 0; i < 10; i++) cpu.step();
      await run(gpu, 10);
      const s = await snapshot(gpu);
      expect(Math.abs(height((i) => s.pos(i)[1]) - height((i) => cpu.bodies.position(i)[1]))).toBeLessThan(0.05);
    }
  });
});
