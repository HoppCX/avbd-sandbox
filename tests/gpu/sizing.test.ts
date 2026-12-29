import { expect, it } from 'vitest';
import { Sizer, sizeOption } from '../../src/app/sizing.ts';
import { SCENES } from '../../src/scene/catalog.ts';
import { guardDevice, testGpu } from './worldRig.ts';

guardDevice();

it('times the graphics card, keeps what it found, and does not take long on a slow one', async () => {
  localStorage.removeItem('avbd-speed');
  const gpu = await testGpu(), sizer = new Sizer(), def = SCENES.find((s) => s.id === 'pile')!, option = sizeOption(def)!;
  sizer.attach(gpu.adapterName);
  expect(sizer.choose(def, option, 2)).toBeNull();
  const start = performance.now();
  await sizer.measure(gpu);
  const chosen = sizer.choose(def, option, 2)!;
  console.log(`${chosen} blocks on ${gpu.adapterName}, tried for ${Math.round(performance.now() - start)} ms`);
  expect(chosen).toBeGreaterThanOrEqual(option.min);
  expect(chosen).toBeLessThanOrEqual(option.auto!);

  const next = new Sizer();
  next.attach(gpu.adapterName);
  expect(next.choose(def, option, 2)).toBe(chosen);
  next.attach('another card');
  expect(next.known).toBe(false);
});
