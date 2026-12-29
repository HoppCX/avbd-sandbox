// The chain reaction in single precision, in three legs that overlap. Each has only the stages it needs, so that a computer without a graphics
// card gets through them in a few minutes. tests/unit/contraption.test.ts runs the whole machine at one go.
import { expect, test } from 'vitest';
import type { GpuWorld } from '../../src/gpu/world.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import {
  FRONT, PLINTH, bellCrank, bigWheel, dominoes, jellyGate, lift, marbleRun, palette, tower, trampoline, trebuchet, type Palette,
} from '../../src/scene/scenes/contraption-stages.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot, type Snapshot } from './worldRig.ts';

guardDevice();

const TIMEOUT = 900_000;
const BALLS = 60;

async function build<T>(stages: (b: SceneBuilder, p: Palette) => T): Promise<{ world: GpuWorld; parts: T }> {
  const b = new SceneBuilder();
  const p = palette(b);
  b.ground();
  b.box([7.75, PLINTH / 2, 1.75], { at: [0.4, PLINTH / 2, -0.35], motion: 'static' });
  const parts = stages(b, p);
  b.params({ substeps: 4, iterations: 5 });
  return { world: await makeWorld(b.build()), parts };
}

/** Seconds until it has happened. */
async function wait(world: GpuWorld, happened: (s: Snapshot) => boolean, seconds: number): Promise<number> {
  const chunk = 20;
  for (let tick = chunk; tick <= 60 * seconds; tick += chunk) {
    await run(world, chunk);
    if (happened(await snapshot(world))) return tick / 60;
  }
  return Infinity;
}

test('the marble sends the iron ball on its way', async () => {
  const { world, parts: { marble, iron } } = await build((b, p) => {
    const { marble } = marbleRun(b, p);
    bellCrank(b, p);
    dominoes(b, p);
    return { marble, iron: lift(b, p).iron };
  });
  const start = world.scene.bodies[iron]!.pos;
  await run(world, 60);
  expect((await snapshot(world)).pos(iron)[0]).toBeCloseTo(start[0], 1);
  world.setBodyVelocity(marble, [1.2, 0, 0]);
  const time = await wait(world, (s) => s.pos(iron)[1] < start[1] - 1, 20);
  console.log(`iron in the bucket after ${time.toFixed(1)} s`);
  expect(time).toBeLessThan(20);
}, TIMEOUT);

test('the iron ball lifts the other one, which finds its way over the sheet and the wheel into the cup', async () => {
  const { world, parts: { iron, gate } } = await build((b, p) => {
    const { iron } = lift(b, p);
    trampoline(b, p);
    bigWheel(b, p);
    return { iron, gate: jellyGate(b, p).gate };
  });
  world.setBodyVelocity(iron, [1, 0, 0]);
  const height = world.scene.bodies[gate]!.pos[1];
  const time = await wait(world, (s) => s.pos(gate)[1] > height + 0.03, 20);
  console.log(`gate open after ${time.toFixed(1)} s`);
  expect(time).toBeLessThan(20);
}, TIMEOUT);

test('the jelly looses the trebuchet, and its stone brings down the crate', async () => {
  const { world, parts: { stone } } = await build((b, p) => {
    jellyGate(b, p);
    const { stone } = trebuchet(b, p);
    b.sphere(0.12, { at: [6.32, 2.3, FRONT], mass: 3 });
    tower(b, p, BALLS);
    return { stone };
  });
  await run(world, 60);
  // Nothing may give way before the stone arrives.
  expect((await settledStats(world)).brokenJoints).toBe(0);
  const { length } = world.scene.bodies;
  const fallen = (s: Snapshot): number => Array.from({ length: BALLS }, (_, i) => s.pos(length - 1 - i)[1]).filter((y) => y < 3).length;
  const time = await wait(world, (s) => fallen(s) > BALLS / 2, 7);
  console.log(`crate down after ${(1 + time).toFixed(1)} s, stone at ${(await snapshot(world)).pos(stone).map((x) => x.toFixed(2)).join(' ')}`);
  expect(time).toBeLessThan(7);
}, TIMEOUT);
