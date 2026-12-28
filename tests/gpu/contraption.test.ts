// The end of the chain reaction in single precision: a ball in the cup of the gate has to bring down the crate at the other end.
import { expect, test } from 'vitest';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { FRONT, PLINTH, jellyGate, palette, tower, trebuchet } from '../../src/scene/scenes/contraption-stages.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot } from './worldRig.ts';

guardDevice();

test('the jelly looses the trebuchet, and its stone breaks the crate', async () => {
  const b = new SceneBuilder();
  const p = palette(b);
  b.ground();
  b.box([7.75, PLINTH / 2, 1.75], { at: [0.4, PLINTH / 2, -0.35], motion: 'static' });
  jellyGate(b, p);
  const { stone } = trebuchet(b, p);
  const { balls } = tower(b, p, 60);
  b.sphere(0.12, { at: [6.32, 2.3, FRONT], mass: 3 });
  b.params({ substeps: 4, iterations: 5 });
  const world = await makeWorld(b.build());
  await run(world, 60);
  // Nothing may give way before the stone arrives.
  expect((await settledStats(world)).brokenJoints).toBe(0);
  await run(world, 260);
  const { brokenJoints } = await settledStats(world);
  const s = await snapshot(world);
  console.log(`${brokenJoints} joints broken, stone at ${s.pos(stone).map((x) => x.toFixed(2)).join(' ')}`);
  expect(brokenJoints).toBeGreaterThan(20);
  expect(balls.filter((i) => s.pos(i)[1] < 3).length).toBeGreaterThan(balls.length / 4);
}, 600_000);
