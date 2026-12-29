// Wind on cloth: the pass on the GPU against the reference solver, and against itself when the world goes back in time.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { BF, BODY, BODY_WORDS } from '../../src/gpu/layout.ts';
import { Engine } from '../../src/gpu/engine.ts';
import { clothBending, SceneBuilder } from '../../src/scene/builder.ts';
import type { SceneDesc, Vec3 } from '../../src/scene/types.ts';
import { guardDevice, makeWorld, run, snapshot, wentBack } from './worldRig.ts';

function flag(wind: Vec3): SceneDesc {
  const b = new SceneBuilder(), d = 0.12;
  b.cloth({
    origin: [2, 1, 0], u: [d, 0, 0], v: [0, d, 0], nx: 8, ny: 5, mass: 0.07, radius: 0.02, stretch: 300, shear: 100, damping: 0.05, ...clothBending(2e-4, d),
    bendDamping: 0.01, material: b.material({ color: [1, 1, 1] }), pin: (i) => i === 0, air: true,
  });
  b.params({ wind, substeps: 2, iterations: 8 });
  b.headroom(8);
  return b.build();
}

describe('air', () => {
  guardDevice();

  it('moves a flag as in the reference', async () => {
    const scene = flag([6, 0, 1.5]), world = await makeWorld(scene), reference = new CpuWorld(scene, {}, { order: 'color', precision: 'f32' });
    // The two visit the vertices in different orders, and a flag soon makes much of little.
    for (const [ticks, most, least] of [[3, 1e-4, 0.02], [37, 0.02, 0.2]] as const) {
      await run(world, ticks);
      for (let t = 0; t < ticks; t++) reference.step();
      const s = await snapshot(world);
      let off = 0, moved = 0;
      scene.bodies.forEach((body, i) => {
        off = Math.max(off, Math.hypot(...s.pos(i).map((x, c) => x - reference.bodies.position(i)[c]!)));
        moved = Math.max(moved, Math.hypot(...s.pos(i).map((x, c) => x - body.pos[c]!)));
      });
      console.info(`flag: ${off.toExponential(2)} m apart after moving ${moved.toFixed(3)} m`);
      expect(moved).toBeGreaterThan(least);
      expect(off).toBeLessThan(most);
    }
  });

  it('gives the same gusts again when the world goes back, though a script changes the wind', async () => {
    const scene = flag([5, 0, 0]);
    scene.update = (rt) => { if (rt.tick % 10 === 0) rt.setWind!([5 + 3 * Math.sin(rt.tick), 0, rt.tick / 20]); };
    const world = await makeWorld(scene);
    await run(world, 34);
    const then = await snapshot(world), wind = world.params.wind;
    await run(world, 8);
    const later = await snapshot(world);
    expect(world.params.wind).not.toEqual(wind);
    world.past.show(33.5);
    expect(world.past.resume()).toBe(34);
    wentBack(world, 34);
    expect(world.params.wind).toEqual(wind);
    const apart = (a: typeof then, b: typeof then): number => Math.max(...scene.bodies.map((_, i) => Math.hypot(...a.pos(i).map((x, c) => x - b.pos(i)[c]!))));
    expect(apart(await snapshot(world), then)).toBeLessThan(1e-5);
    await run(world, 8);
    const off = apart(await snapshot(world), later);
    console.info(`flag: ${off.toExponential(2)} m apart eight ticks after going back`);
    expect(apart(then, later)).toBeGreaterThan(0.03);
    expect(off).toBeLessThan(2e-3);
  });

  it('passes over the dead, and costs nothing where nobody feels it', async () => {
    const scene = flag([0, 0, 6]);
    scene.params.gravity = [0, 0, 0];
    const world = await makeWorld(scene);
    const { engine } = world as unknown as { engine: Engine };
    // Everything but the corner far from the pole.
    const dead = scene.bodies.flatMap((_, i) => (i !== 7 && scene.bodies[i]!.motion === 'dynamic' ? [i] : []));
    for (const i of dead) engine.device.queue.writeBuffer(engine.buffers.bodies, (i * BODY_WORDS + BODY.flags) * 4, new Uint32Array([BF.DYNAMIC | BF.PARTICLE | BF.DEAD]));
    await run(world, 5);
    expect(Math.hypot(...(await snapshot(world)).vel(7))).toBeLessThan(1e-3);
    const still = flag([6, 0, 0]);
    delete still.surfaces[0]!.air;
    const other = await makeWorld(still);
    expect((other as unknown as { engine: Engine }).engine.air).toBeNull();
  });
});
