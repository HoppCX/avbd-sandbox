// What machines need of the world: winches, and magnets that take hold and let go.
import { describe, expect, it } from 'vitest';
import { Grips } from '../../src/app/grips.ts';
import type { GpuWorld } from '../../src/gpu/world.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { Hold, SceneDesc } from '../../src/scene/types.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot, testGpu, wentBack } from './worldRig.ts';

/** A magnet on two ropes under a beam, above a block of 900 kg. */
function hoist(): { scene: SceneDesc; magnet: number; load: number; ropes: number[] } {
  const b = new SceneBuilder();
  b.ground();
  const beam = b.box([1, 0.1, 0.1], { at: [0, 5, 0], motion: 'static' });
  const magnet = b.box([0.25, 0.1, 0.25], { at: [0, 1, 0], mass: 60 });
  const ropes = [-0.2, 0.2].map((x) => b.rope(beam, [x, 4.9, 0], magnet, [x, 1.1, 0]));
  const load = b.box([0.4, 0.4, 0.4], { at: [0, 0.4, 0], mass: 900 });
  return { scene: b.build(), magnet, load, ropes };
}
const reel = (world: GpuWorld, ropes: readonly number[], speed: number): void => ropes.forEach((r) => world.setReelSpeed(r, speed));

describe('machines', () => {
  guardDevice();

  it('winds a rope at the speed asked for, holds it, and does so again after going back in time', async () => {
    const { scene, magnet, ropes } = hoist();
    const world = await makeWorld(scene);
    reel(world, ropes, -0.5);
    await run(world, 60);
    const up = (await snapshot(world)).pos(magnet)[1];
    expect(up).toBeCloseTo(1.5, 2);
    reel(world, ropes, 0);
    await run(world, 40);
    expect((await snapshot(world)).pos(magnet)[1]).toBeCloseTo(up, 2);
    expect((await settledStats(world)).maxJointError).toBeLessThan(0.002);
    world.past.show(42.5);
    expect(world.past.resume()).toBe(43);
    wentBack(world, 43);
    const then = (await snapshot(world)).pos(magnet)[1];
    expect(then).toBeCloseTo(1 + (43 * 0.5) / 60, 2);
    await run(world, 6);
    expect((await snapshot(world)).pos(magnet)[1]).toBeCloseTo(then + 0.05, 2);
    reel(world, ropes, 0);
    await run(world, 10);
    expect((await snapshot(world)).pos(magnet)[1]).toBeCloseTo(then + 0.05, 2);
  });

  it('takes hold of a block with a magnet, lifts it and lets go', async () => {
    const { scene, magnet, load, ropes } = hoist();
    const world = await makeWorld(scene), grips = new Grips(() => world), hold: Hold = { body: -1, joint: -1 };
    const live = async (ticks: number, on: boolean): Promise<void> => {
      for (let i = 0; i < ticks; i++) {
        if (on) grips.grip(hold, magnet, { at: [0, -0.1, 0], direction: [0, -1, 0], reach: 0.03, strength: 150_000 }, i);
        await run(world, 1);
        await (await testGpu()).device.queue.onSubmittedWorkDone();
      }
    };
    await live(12, true);
    expect(hold.body).toBe(-1); // ten centimetres are too far
    reel(world, ropes, 0.4);
    await live(24, true);
    expect(hold.body).toBe(load);
    reel(world, ropes, -0.4);
    await live(70, true);
    const lifted = (await snapshot(world)).pos(load)[1];
    expect(lifted).toBeGreaterThan(0.6);
    reel(world, ropes, 0);
    await live(20, true);
    expect((await settledStats(world)).maxJointError).toBeLessThan(0.004);
    grips.release(hold);
    expect(hold).toEqual({ body: -1, joint: -1 });
    await live(40, false);
    expect((await snapshot(world)).pos(load)[1]).toBeLessThan(0.41);
    // What was let go can be taken again.
    reel(world, ropes, 0.4);
    await live(60, true);
    expect(hold.body).toBe(load);
  });
});
