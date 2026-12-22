// Every scene of the catalogue has to load and run on the GPU at small settings, exactly as the app would run it.
import { describe, expect, it } from 'vitest';
import { SCENES } from '../../src/scene/catalog.ts';
import { guardDevice, makeWorld, run, settledStats, smallest, snapshot } from './worldRig.ts';

const TICKS = 40;

describe('catalogue', () => {
  guardDevice();
  it.each(SCENES.map((s) => [s.id, s] as const))('%s runs', async (_id, def) => {
    const scene = def.build(smallest(def));
    const world = await makeWorld(scene);
    const start = performance.now();
    await run(world, TICKS, { x: 0.5, y: 1, action: true });
    const ms = (performance.now() - start) / TICKS;
    const s = await snapshot(world);
    expect([...s.poses, ...s.velocities].every(Number.isFinite)).toBe(true);
    let fastest = 0, lowest = 0;
    scene.bodies.forEach((b, i) => {
      if (b.motion !== 'dynamic') return;
      fastest = Math.max(fastest, Math.hypot(...s.vel(i)));
      lowest = Math.min(lowest, s.pos(i)[1]);
    });
    const stats = await settledStats(world);
    console.log(`${def.id}: ${ms.toFixed(1)} ms/tick, ${world.bodyCount} bodies, fastest ${fastest.toFixed(1)}, lowest ${lowest.toFixed(2)}, penetration ${(stats.maxPenetration * 1000).toFixed(1)} mm, joint ${(stats.maxJointError * 1000).toFixed(1)} mm, colours ${stats.colors}, jacobi ${stats.jacobiBodies}, broken ${stats.brokenJoints}`);
    expect(stats.tick).toBeGreaterThan(TICKS / 2);
    expect(stats.overflow).toBe(false);
    // Nothing is shot out of a scene in its first moments, and nothing falls through the floor.
    expect(fastest).toBeLessThan(60);
    expect(lowest).toBeGreaterThan(-1);
  });

  it('the wall of Fig. 1 has room for its contacts from the start', async () => {
    // The densest scene, and large enough that the room for spawned bodies does not hide a plan that is too small.
    const def = SCENES.find((s) => s.id === 'pile')!;
    const scene = def.build({ ...smallest(def), count: 12_000 });
    const world = await makeWorld(scene);
    let most = 0;
    for (let i = 0; i < 6; i++) {
      await run(world, 2);
      const stats = await settledStats(world);
      expect(stats.overflow).toBe(false);
      most = Math.max(most, stats.manifolds);
    }
    console.log(`pile: ${most} manifolds for ${scene.colliders.length} colliders`);
    expect(most).toBeGreaterThan(5 * scene.colliders.length);
  });
});
