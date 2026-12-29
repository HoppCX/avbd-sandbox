// The beach animal is the hardest load of closed loops in the catalogue. On the GPU it has to walk as it does on the CPU.
import { describe, expect, it } from 'vitest';
import { findScene } from '../../src/scene/catalog.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot } from './worldRig.ts';

describe('walker', () => {
  guardDevice();
  it('walks a metre without falling or coming apart', async () => {
    const scene = findScene('walker')!.build({ herd: 1 });
    const world = await makeWorld(scene);
    const start = scene.bodies[scene.follow!]!.pos;
    await run(world, 90);
    const now = (await snapshot(world)).pos(scene.follow!);
    const stats = await settledStats(world);
    console.log(`walked ${Math.hypot(now[0] - start[0], now[2] - start[2]).toFixed(2)} m, joints ${(stats.maxJointError * 1000).toFixed(2)} mm, ${stats.colors} colours`);
    expect(Math.hypot(now[0] - start[0], now[2] - start[2])).toBeGreaterThan(1);
    expect(Math.abs(now[1] - start[1])).toBeLessThan(0.08);
    expect(stats.maxJointError).toBeLessThan(0.005);
    expect(stats.brokenJoints).toBe(0);
  }, 600_000);
});
