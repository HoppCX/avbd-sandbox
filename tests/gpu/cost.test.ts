import { afterEach, describe, expect, it } from 'vitest';
import { SCENES, defaultOptions } from '../../src/scene/catalog.ts';
import { guardDevice, makeWorld, run } from './worldRig.ts';

// What a tick asks of the graphics card. The numbers hardly differ between machines, so they tell what a change costs where there is no card to time it on.
// tools/bench-count.mjs tells which kernels they belong to.
interface Cost { direct: number; indirect: number; groups: number; passes: number; buffers: number }

const undo: (() => void)[] = [];
afterEach(() => { for (const f of undo.splice(0)) f(); });

function counting(): Cost {
  const cost: Cost = { direct: 0, indirect: 0, groups: 0, passes: 0, buffers: 0 };
  const watch = <T extends object, K extends keyof T>(proto: T, name: K, seen: (...args: number[]) => void): void => {
    const original = proto[name] as (...args: unknown[]) => unknown;
    proto[name] = function (this: T, ...args: unknown[]) { seen(...(args as number[])); return original.apply(this, args); } as T[K];
    undo.push(() => { proto[name] = original as T[K]; });
  };
  watch(GPUComputePassEncoder.prototype, 'dispatchWorkgroups', (x, y = 1, z = 1) => { cost.direct++; cost.groups += x! * y * z; });
  watch(GPUComputePassEncoder.prototype, 'dispatchWorkgroupsIndirect', () => { cost.indirect++; });
  watch(GPUCommandEncoder.prototype, 'beginComputePass', () => { cost.passes++; });
  watch(GPUDevice.prototype, 'createBuffer', () => { cost.buffers++; });
  return cost;
}

const TICKS = 16;

describe('a tick', () => {
  guardDevice();

  // At most so many per tick, on average over sixteen, which includes those that measure and sort.
  it.each([
    ['wall', {}, 40, { direct: 265, indirect: 29, groups: 3800 }],
    ['suspension', {}, 30, { direct: 530, indirect: 75, groups: 1000 }],
    ['pile', { count: 6000 }, 20, { direct: 64, indirect: 80, groups: 2200 }],
  ] as const)('of %s %j asks for no more than it has to', async (id, options, warm, most) => {
    const def = SCENES.find((s) => s.id === id)!;
    const world = await makeWorld(def.build({ ...defaultOptions(def), ...options }));
    world.timingEvery = Infinity;
    await run(world, warm);
    const cost = counting();
    await run(world, TICKS);
    const each = Object.fromEntries(Object.entries(cost).map(([k, n]) => [k, n / TICKS])) as unknown as Cost;
    console.log(`${id}: ${Object.entries(each).map(([k, n]) => `${k} ${n.toFixed(1)}`).join(', ')}`);
    for (const key of ['direct', 'indirect', 'groups'] as const) expect(each[key], key).toBeLessThanOrEqual(most[key]);
  });
});
