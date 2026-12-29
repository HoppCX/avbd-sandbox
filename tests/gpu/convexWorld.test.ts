// Cylinders and hulls in whole worlds on the GPU, beside the same worlds on the reference solver.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import * as Q from '../../src/math/quat.ts';
import { createRng } from '../../src/math/rng.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { Vec3 } from '../../src/scene/types.ts';
import { fallSpeed } from '../unit/avbd-impacts.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot } from './worldRig.ts';

const lying = Q.fromAxisAngle([1, 0, 0], Math.PI / 2);
const wedge = [-0.25, 0.25].flatMap((z): Vec3[] => [[-0.4, 0, z], [0.4, 0, z], [-0.4, 0.4, z]]);
const block = [-1, 1].flatMap((x) => [-1, 1].flatMap((z): Vec3[] => [[0.3 * x, 0, 0.2 * z], [0.24 * x, 0.2, 0.16 * z]]));

describe('cylinders and hulls', () => {
  guardDevice();

  it('roll and stand as on the reference solver', async () => {
    const b = new SceneBuilder();
    b.ground();
    b.box([4, 0.1, 1], { at: [0, 0.1, 6], motion: 'static' });
    const barrel = b.cylinder(0.3, 0.4, { at: [-2, 0.3, 0], rot: lying, vel: [2, 0, 0], spin: [0, 0, -2 / 0.3] });
    const onBox = b.cylinder(0.3, 0.4, { at: [-2, 0.5, 6], rot: lying, vel: [2, 0, 0], spin: [0, 0, -2 / 0.3] });
    const capsule = b.capsule(0.3, 0.4, { at: [-2, 0.3, -2], rot: lying, vel: [2, 0, 0], spin: [0, 0, -2 / 0.3] }), ball = b.sphere(0.3, { at: [-2, 0.3, -4], vel: [2, 0, 0], spin: [0, 0, -2 / 0.3] });
    const coins = Array.from({ length: 6 }, (_, i) => b.cylinder(0.2, 0.03, { at: [0, 0.03 + 0.06 * i, 2] }));
    const stones = Array.from({ length: 4 }, (_, i) => b.hull(block, { at: [2, 0.2 * i, 2] }));
    const slab = b.hull(wedge, { at: [-2, 0, 2] }), scene = b.build();
    const cpu = new CpuWorld(scene), gpu = await makeWorld(scene);
    for (let i = 0; i < 90; i++) cpu.step();
    await run(gpu, 90);
    const now = await snapshot(gpu), stats = await settledStats(gpu);
    for (const i of [barrel, onBox, capsule, ball, ...coins, ...stones, slab]) {
      const want = cpu.bodies.position(i), got = now.pos(i);
      expect(Math.hypot(...want.map((v, k) => v - got[k]!)), `body ${i}: ${got} instead of ${want}`).toBeLessThan(0.004);
    }
    expect(now.pos(barrel)[0]).toBeGreaterThan(0.8);
    for (const i of coins) expect(now.up(i)).toBeGreaterThan(0.9999);
    expect(stats.overflow).toBe(false);
  }, 120_000);

  it('pile up without gaining energy or sinking into each other', async () => {
    const b = new SceneBuilder(), rng = createRng(3);
    b.ground({ friction: 0.6 });
    for (let i = 0; i < 24; i++) {
      const options = {
        at: [((i % 2) - 0.5) * 0.7 + rng.range(-0.05, 0.05), 0.6 + 0.55 * Math.floor(i / 4), ((Math.floor(i / 2) % 2) - 0.5) * 0.7 + rng.range(-0.05, 0.05)] as Vec3,
        rot: Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]), density: 1000 * 30 ** rng.range(-0.5, 0.5),
      };
      if (i % 4 === 0) b.cylinder(rng.range(0.1, 0.25), rng.range(0.1, 0.25), options);
      else if (i % 4 === 1) b.cylinder(rng.range(0.15, 0.25), 0.02, options);
      else if (i % 4 === 2) b.hull(wedge, options);
      else b.hull(Array.from({ length: 14 }, (): Vec3 => { const p: Vec3 = [rng.gauss(), rng.gauss(), rng.gauss()], l = Math.hypot(...p) / 0.25; return [p[0] / l, p[1] / l, p[2] / l]; }), options);
    }
    const scene = b.build(), world = await makeWorld(scene);
    let top = 0, lowest = Infinity;
    for (let k = 0; k < 24; k++) {
      await run(world, 6);
      const s = await snapshot(world);
      scene.bodies.forEach((body, i) => { if (body.motion === 'dynamic') { top = Math.max(top, Math.hypot(...s.vel(i))); lowest = Math.min(lowest, s.pos(i)[1]); } });
    }
    console.log(`top speed ${(top / fallSpeed(scene)).toFixed(2)} x free fall`);
    expect(top / fallSpeed(scene)).toBeLessThan(1.3);
    expect(lowest).toBeGreaterThan(0.012);
  }, 120_000);
});
