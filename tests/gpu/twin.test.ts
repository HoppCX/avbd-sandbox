import { describe, expect, it } from 'vitest';
import type { Rival } from '../../src/app/compare.ts';
import { rivalParams } from '../../src/app/compare.ts';
import { TwinWorld, meanDistance } from '../../src/app/twin.ts';
import { GpuWorld } from '../../src/gpu/world.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { defaultOptions, findScene } from '../../src/scene/catalog.ts';
import type { SceneDesc } from '../../src/scene/types.ts';
import type { SimWorld } from '../../src/sim/types.ts';
import { trackMemory } from './helpers.ts';
import { guardDevice, testGpu } from './worldRig.ts';

async function twins(scene: SceneDesc, rival: Rival): Promise<TwinWorld> {
  const gpu = await testGpu(), first = await GpuWorld.create(gpu, scene);
  return new TwinWorld(gpu.device, first, await GpuWorld.create(gpu, scene, rivalParams(first.params, rival)), rival, () => 0);
}

async function run(world: SimWorld, ticks: number): Promise<void> {
  const { queue } = (await testGpu()).device;
  for (let i = 1; i <= ticks; i++) {
    world.step();
    if (i % 4 === 0 || i === ticks) await queue.onSubmittedWorkDone();
  }
  await new Promise((r) => setTimeout(r, 0));
}

/** Mean distance between the bodies of the two, read back in full. */
async function apart(world: TwinWorld, bodies: readonly number[]): Promise<number> {
  const [a, b] = await Promise.all([world.first.readState(), world.second.readState()]);
  expect(a.poses.length).toBe(b.poses.length);
  return meanDistance(new Float32Array([...a.poses, ...b.poses]), bodies);
}

describe('two worlds side by side', () => {
  guardDevice();

  it('with the same settings stay the same, whatever is done to them', async () => {
    const b = new SceneBuilder();
    b.ground();
    const boxes = Array.from({ length: 6 }, (_, i) => b.box([0.25, 0.25, 0.25], { at: [0.05 * i, 0.25 + 0.5 * i, 0] }));
    const lone = b.box([0.25, 0.25, 0.25], { at: [2, 0.25, 0] });
    // Both sides may use the same number of iterations: then nothing sets them apart.
    const world = await twins(b.build(), { by: 'iterations', value: 10 });
    await run(world, 8);
    world.grab(lone, [0, 0.25, 0], [2, 1.5, 0]);
    await run(world, 8);
    world.moveGrab([1.5, 2, 0.5]);
    const ball = world.spawn({ shape: { type: 'sphere', radius: 0.2 }, pos: [0.3, 3, 2], linVel: [0, 0, -12], density: 3000 });
    await run(world, 12);
    world.releaseGrab();
    world.field({ kind: 'blast', center: [0.5, 0, 0], radius: 3, strength: 4 });
    world.remove(boxes[5]!);
    await run(world, 16);
    expect(world.first.stats.tick).toBe(world.second.stats.tick);
    expect(world.first.stats.tick).toBeGreaterThan(30);
    expect(world.first.bodyCount).toBe(world.second.bodyCount);
    // Contacts are found in whatever order the threads come, so the last digits may differ.
    expect(await apart(world, [...boxes.slice(0, 5), lone, ball])).toBeLessThan(0.02);
    world.destroy();
  });

  it('go back in time together, and on from there', async () => {
    const def = findScene('springs')!, world = await twins(def.build(defaultOptions(def)), { by: 'method' });
    await run(world, 20);
    const { past } = world, mark = past!.mark();
    const then = await Promise.all([world.first.readState(), world.second.readState()]);
    await run(world, 15);
    past!.show(12);
    expect([world.first.past!.at, world.second.past!.at]).toEqual([12, 12]);
    past!.show(past!.last);
    expect(past!.holds(mark)).toBe(true);
    expect(past!.revert(mark)).toBe(true);
    const now = await Promise.all([world.first.readState(), world.second.readState()]);
    // Positions come back to the bit, rotations to 2e-6. The fourth word is the margin of the search for contacts, which every tick finds anew.
    now.forEach(({ poses }, side) => poses.forEach((value, i) => {
      const before = then[side]!.poses[i]!, word = i % 8;
      if (word < 3) expect(value).toBe(before);
      else if (word > 3) expect(Math.abs(value - before)).toBeLessThan(3e-6);
    }));
    await run(world, 4);
    expect([world.first.past!.last, world.second.past!.last]).toEqual([24, 24]);
    // What was remembered of one world alone is no place for two to go to.
    expect(past!.holds(world.first.past!.mark())).toBe(false);
    world.destroy();
  });

  it('come apart where plain VBD fails, and say by how much', async () => {
    const def = findScene('springs')!, scene = def.build(defaultOptions(def)), world = await twins(scene, { by: 'method' });
    expect([world.first.params.method, world.second.params.method]).toEqual(['avbd', 'vbd']);
    await run(world, 60);
    const moving = scene.bodies.flatMap((d, i) => (d.motion === 'dynamic' ? [i] : []));
    const real = await apart(world, moving), told = world.read();
    expect(real).toBeGreaterThan(0.2);
    expect(told.apart! / real).toBeGreaterThan(0.8);
    expect(told.apart! / real).toBeLessThan(1.2);
    world.destroy();
  });

  it('leave nothing behind when they part', async () => {
    const gpu = await testGpu(), def = findScene('springs')!, scene = def.build(defaultOptions(def));
    const memory = trackMemory(gpu.device);
    try {
      const first = await GpuWorld.create(gpu, scene);
      // Some buffers are made when they are used for the first time.
      await run(first, 12);
      // The past of the first world grows while it runs, with or without a second one.
      const alone = memory.without('history'), { bytes } = memory;
      const world = new TwinWorld(gpu.device, first, await GpuWorld.create(gpu, scene, { method: 'vbd' }), { by: 'method' }, () => 0);
      expect(memory.bytes).toBeGreaterThan(1.8 * bytes);
      await run(world, 12);
      expect(world.separate()).toBe(first);
      expect(memory.without('history')).toEqual(alone);
      first.step();
      await gpu.device.queue.onSubmittedWorkDone();
      first.destroy();
      expect(memory.count).toBe(0);
    } finally {
      memory.stop();
    }
  });
});
