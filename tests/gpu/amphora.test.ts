// The welds of the jar on the GPU: none may give way under its own weight, and those near an iron ball must.
import { describe, expect, it } from 'vitest';
import { findScene } from '../../src/scene/catalog.ts';
import type { SpawnSpec } from '../../src/scene/types.ts';
import { guardDevice, makeWorld, settledStats, snapshot, testGpu } from './worldRig.ts';

describe('amphora', () => {
  guardDevice();
  it('stands, and breaks where it is hit', async () => {
    const scene = findScene('amphora')!.build({}), nothing = (): void => {}, balls: SpawnSpec[] = [];
    for (const action of [false, true]) {
      scene.update!({ tick: 0, time: 0, input: { x: 0, y: 0, action }, field: nothing, setBodyVelocity: nothing, setMotorSpeed: nothing, spawn: (spec) => { balls.push(spec); } });
    }
    const world = await makeWorld(scene);
    const run = async (ticks: number): Promise<void> => {
      for (let i = 0; i < ticks; i++) {
        world.step();
        if (i % 8 === 7) await (await testGpu()).device.queue.onSubmittedWorkDone();
      }
    };
    await run(30);
    const before = await settledStats(world), still = await snapshot(world);
    const moved = scene.bodies.map((b, i) => { const p = still.pos(i); return b.motion === 'dynamic' ? Math.hypot(p[0] - b.pos[0], p[1] - b.pos[1], p[2] - b.pos[2]) : 0; });
    console.log(`farthest ${(Math.max(...moved) * 1000).toFixed(1)} mm, ${before.colors} colours, ${before.manifolds} manifolds, ${before.brokenJoints} broken`);
    expect(before.brokenJoints).toBe(0);
    expect(before.overflow).toBe(false);

    // The same ball, for the last few ticks of its flight.
    const [ball] = balls as [SpawnSpec], v = ball.linVel!, flown = 0.27;
    world.spawn({ ...ball, pos: [ball.pos[0] + v[0] * flown, ball.pos[1] + v[1] * flown - 4.905 * flown ** 2, ball.pos[2] + v[2] * flown], linVel: [v[0], v[1] - 9.81 * flown, v[2]] });
    await run(20);
    const after = await settledStats(world), now = await snapshot(world);
    console.log(`${after.brokenJoints} of ${scene.joints.length} welds broken, ${after.manifolds} manifolds`);
    expect(after.brokenJoints).toBeGreaterThan(40);
    expect(after.brokenJoints).toBeLessThan(scene.joints.length * 0.5);
    expect(after.overflow).toBe(false);
    scene.bodies.forEach((_, i) => expect(now.pos(i).every(Number.isFinite)).toBe(true));
  }, 600_000);
});
