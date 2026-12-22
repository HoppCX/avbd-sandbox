// Piles that used to explode, on the whole engine. The CPU counterpart is tests/unit/avbd-impacts.test.ts.
import { describe, expect, it } from 'vitest';
import type { SceneDesc, SolverParams } from '../../src/scene/types.ts';
import { fallSpeed, jackPile, mixedDrop } from '../unit/avbd-impacts.ts';
import { guardDevice, makeWorld, run, snapshot } from './worldRig.ts';

/** Largest speed over the run, relative to a free fall from the top of the scene. */
async function topSpeed(scene: SceneDesc, params: Partial<SolverParams>, ticks: number): Promise<number> {
  const world = await makeWorld(scene, params);
  let top = 0;
  for (let k = 0; k < ticks / 5; k++) {
    await run(world, 5);
    const s = await snapshot(world);
    scene.bodies.forEach((b, i) => { if (b.motion === 'dynamic') top = Math.max(top, Math.hypot(...s.vel(i))); });
  }
  return top / fallSpeed(scene);
}

describe('impacts create no energy', () => {
  guardDevice();

  // 30 iterations: with 10 the cone rows that failed here did not fail yet.
  it('tight cone joints in a pile of jacks', async () => {
    for (const seed of [1, 2, 3]) {
      const top = await topSpeed(jackPile(12, seed, 0.02, 0.02), { iterations: 30 }, 120);
      console.log(`jacks, seed ${seed}: ${top.toFixed(2)} x free fall`);
      expect(top).toBeLessThan(1.3);
    }
  });

  it('mixed shapes and masses with 8 substeps of 3 iterations', async () => {
    for (const seed of [1, 2, 3]) {
      const top = await topSpeed(mixedDrop(16, seed), { substeps: 8, iterations: 3 }, 90);
      console.log(`drop, seed ${seed}: ${top.toFixed(2)} x free fall`);
      expect(top).toBeLessThan(1.3);
    }
  });
});
