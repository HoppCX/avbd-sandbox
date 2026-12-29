// A world before its solver is compiled: it can be drawn, and whatever is asked of it happens once the kernels are there. Every test has a
// device of its own, because pipelines are kept per device.
import { afterEach, expect, test } from 'vitest';
import { compiled } from '../../src/gpu/compile.ts';
import { acquireDevice, type GpuContext } from '../../src/gpu/device.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { POSE_WORDS } from '../../src/gpu/layout.ts';
import { GpuWorld } from '../../src/gpu/world.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { SceneDesc } from '../../src/scene/types.ts';

const errors: string[] = [];
afterEach(() => expect(errors.splice(0)).toEqual([]));

async function freshGpu(): Promise<GpuContext> {
  const gpu = await acquireDevice();
  gpu.device.addEventListener('uncapturederror', (e) => { errors.push(e.error.message); });
  return gpu;
}

/** Ground, and two boxes in the air. */
function boxes(): SceneDesc {
  const b = new SceneBuilder();
  b.ground();
  b.box([0.25, 0.25, 0.25], { at: [0, 3, 0] });
  b.box([0.25, 0.25, 0.25], { at: [2, 3, 0] });
  return b.build();
}

const heights = async (world: GpuWorld): Promise<number[]> => {
  const { poses } = await world.readState();
  return [1, 2].map((i) => poses[i * POSE_WORDS + 1]!);
};
const down = [0, -1, 0] as const;

test('shows its first poses at once and stands still until it is ready', async () => {
  const gpu = await freshGpu(), world = await GpuWorld.open(gpu, boxes());
  expect(world.progress).toBeLessThan(1);
  world.step();
  expect(new Float32Array(await readBuffer(gpu.device, world.render.posesCurr, POSE_WORDS * 4, 12))).toEqual(new Float32Array([0, 3, 0]));
  await world.ready;
  expect(world.progress).toBe(1);
  expect(await heights(world)).toEqual([3, 3]);
  for (let i = 0; i < 10; i++) world.step();
  expect((await heights(world))[0]).toBeLessThan(2.95);
});

test('does later what was asked of it before', async () => {
  const gpu = await freshGpu(), world = await GpuWorld.open(gpu, boxes());
  const hit = world.pick([0, 9, 0], [...down]);
  world.spawn({ shape: { type: 'sphere', radius: 0.2 }, pos: [5, 5, 0] });
  expect(world.bodyCount).toBe(3);
  world.field({ kind: 'blast', center: [2, 2.5, 0], radius: 1.5, strength: 12 });
  const box = await hit;
  expect(box).toMatchObject({ body: 1, dynamic: true });
  // Hang the first box from thin air. Its scene has no links, so this needs kernels nobody has asked for yet.
  expect(world.link(box!, { ...box!, body: -1, point: [0, 6, 0] }, 'rope')).toBe(0);
  await world.ready;
  await compiled(gpu.device);
  for (let i = 0; i < 90; i++) {
    world.step();
    if (i % 10 === 9) await gpu.device.queue.onSubmittedWorkDone();
  }
  const [hanging, thrown] = await heights(world);
  expect(hanging).toBeCloseTo(3, 1);
  expect(thrown).toBeGreaterThan(4);
});

test('compiles for the first tick only what the scene takes', async () => {
  const gpu = await freshGpu(), asked: string[] = [];
  const original = gpu.device.createComputePipelineAsync.bind(gpu.device);
  gpu.device.createComputePipelineAsync = (d) => { asked.push(d.label!); return original(d); };
  const world = await GpuWorld.open(gpu, boxes());
  await world.ready;
  const first = asked.slice(0, asked.indexOf('finish.info') + 1);
  await compiled(gpu.device);
  expect(first.length).toBeGreaterThan(20);
  expect(first.length).toBeLessThan(40);
  for (const label of ['init.initTets', 'dual.dualSprings', 'links.cutJoints', 'raycast', 'stats.merge', 'sort.scatter']) {
    expect(first).not.toContain(label);
    expect(asked).toContain(label);
  }
  // Once each, whoever asked for them.
  world.destroy();
  const more = asked.length;
  await (await GpuWorld.open(gpu, boxes())).ready;
  expect(asked.length).toBe(more);
});
