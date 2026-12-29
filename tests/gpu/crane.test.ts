// The magnet of the crane takes hold of the stone below it, and four ropes on winches lift it, on the GPU as on the CPU.
import { describe, expect, it } from 'vitest';
import { Grips } from '../../src/app/grips.ts';
import { findScene } from '../../src/scene/catalog.ts';
import type { Hold } from '../../src/scene/types.ts';
import * as v3 from '../../src/math/vec.ts';
import { guardDevice, makeWorld, settledStats, snapshot, testGpu } from './worldRig.ts';

describe('crane', () => {
  guardDevice();
  it('lifts a stone and holds it still', async () => {
    const scene = findScene('crane')!.build({ courses: 4 });
    const world = await makeWorld(scene), grips = new Grips(() => world), hold = scene.memory![0] as Hold;
    const { queue } = (await testGpu()).device;
    let tick = 0;
    const drive = async (ticks: number, y: number, until = (): boolean => false): Promise<void> => {
      for (let i = 0; i < ticks && !until(); i++, tick++) {
        scene.update!({
          tick, time: tick / 60, input: { x: 0, y: 0, action: false, right: { x: 0, y } }, field: () => {}, spawn: () => {}, setBodyVelocity: () => {},
          setMotorSpeed: (j, s) => world.setMotorSpeed(j, s), setReelSpeed: (r, s) => world.setReelSpeed(r, s),
          grip: (h, holder, spec) => grips.grip(h, holder, spec, tick), release: (h) => grips.release(h),
        });
        world.step();
        if (i % 2 === 1) await queue.onSubmittedWorkDone();
      }
    };
    await drive(330, -1, () => hold.body >= 0);
    expect(scene.bodies[hold.body]?.mass).toBeGreaterThan(1200);
    const stone = hold.body;
    await drive(150, 1);
    await drive(60, 0);
    const before = (await snapshot(world)).pos(stone);
    expect(before[1]).toBeGreaterThan(1);
    await drive(60, 0);
    const after = (await snapshot(world)).pos(stone), stats = await settledStats(world);
    console.log(`lifted to ${after[1].toFixed(3)} m, moved ${(v3.distance(before, after) * 1000).toFixed(2)} mm in a second, joints ${(stats.maxJointError * 1000).toFixed(2)} mm`);
    expect(hold.body).toBe(stone);
    expect(v3.distance(before, after)).toBeLessThan(0.006);
    expect(stats.maxJointError).toBeLessThan(0.004);
    expect(stats.brokenJoints).toBe(0);
  });
});
