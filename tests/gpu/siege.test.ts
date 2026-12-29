// On the GPU the castle has to stand as still as on the CPU, although its stones are solved in another order every step.
import { describe, expect, it } from 'vitest';
import { findScene } from '../../src/scene/catalog.ts';
import { guardDevice, makeWorld, settledStats, snapshot, testGpu } from './worldRig.ts';

describe('siege', () => {
  guardDevice();
  it('stands still while nobody shoots', async () => {
    const scene = findScene('siege')!.build({ count: 600 });
    const world = await makeWorld(scene);
    for (let i = 0; i < 40; i++) {
      world.step();
      if (i % 8 === 7) await (await testGpu()).device.queue.onSubmittedWorkDone();
    }
    const now = await snapshot(world);
    const stats = await settledStats(world);
    let farthest = 0;
    scene.bodies.forEach((b, i) => {
      if (b.motion !== 'dynamic' || b.mass < 40 || b.pos[2] > 8) return;
      const p = now.pos(i);
      farthest = Math.max(farthest, Math.hypot(p[0] - b.pos[0], p[1] - b.pos[1], p[2] - b.pos[2]));
    });
    console.log(`farthest stone ${(farthest * 1000).toFixed(1)} mm, ${stats.colors} colours, ${stats.manifolds} manifolds`);
    expect(farthest).toBeLessThan(0.01);
    expect(stats.brokenJoints).toBe(0);
    expect(stats.overflow).toBe(false);
  }, 600_000);
});
