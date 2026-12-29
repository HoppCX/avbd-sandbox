import { afterAll, beforeAll, expect, test } from 'vitest';
import { compiled } from '../../src/gpu/compile.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { RadixSort } from '../../src/gpu/passes/sort.ts';
import { deviceErrors, storage, testDevice } from './helpers.ts';
import { random } from './rng.ts';

let device: GPUDevice;
let sorter: RadixSort;
beforeAll(async () => { device = await testDevice(); sorter = RadixSort.create(device); await compiled(device); });
afterAll(() => { expect(deviceErrors).toEqual([]); });

/** Sorts on the GPU with the original index as payload, which exposes any loss of stability. */
async function check(keys: Uint32Array<ArrayBuffer>, count = keys.length, capacity = count): Promise<void> {
  const payload = Uint32Array.from(keys, (_, i) => i);
  const k = storage(device, keys), v = storage(device, payload);
  const ka = storage(device, keys.byteLength), va = storage(device, keys.byteLength);
  const job = sorter.job({ keys: k, values: v, keysAlt: ka, valuesAlt: va }, capacity);
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  job.encode(pass, count);
  pass.end();
  device.queue.submit([encoder.finish()]);
  const gotKeys = new Uint32Array(await readBuffer(device, k)), gotValues = new Uint32Array(await readBuffer(device, v));

  const order = payload.slice(0, count).sort((a, b) => keys[a]! - keys[b]! || a - b);
  let bad = -1;
  for (let i = 0; i < keys.length && bad < 0; i++) {
    const want = i < count ? order[i]! : i;
    if (i < gotKeys.length && (gotValues[i] !== want || gotKeys[i] !== keys[want])) bad = i;
  }
  expect(bad === -1 ? 'sorted' : `slot ${bad}: key ${gotKeys[bad]} value ${gotValues[bad]}, expected value ${order[bad]}`).toBe('sorted');
  job.destroy();
  for (const b of [k, v, ka, va]) b.destroy();
}

function randomKeys(n: number, bits: number, seed = n): Uint32Array<ArrayBuffer> {
  const next = random(seed);
  return Uint32Array.from({ length: n }, () => Math.floor(next() * 2 ** bits));
}

test.each([4, 5, 777, 1023, 1024, 1025, 2048, 4095, 4096, 4097, 65_536, 100_001])('%i random 32-bit keys', async (n) => { await check(randomKeys(n, 32)); });

test('half a million 30-bit keys', async () => { await check(randomKeys(500_000, 30)); });

test('stable when there are few distinct keys', async () => {
  await check(randomKeys(900, 2));
  await check(randomKeys(20_000, 3));
});

test('all keys equal', async () => {
  await check(new Uint32Array(700).fill(0x12345678));
  await check(new Uint32Array(5000).fill(0x12345678));
});

test('real 0xffffffff keys are not confused with block padding', async () => {
  for (const n of [600, 3500]) await check(randomKeys(n, 32).map((k, i) => (i % 3 === 0 ? 0xffffffff : k)));
});

test('already sorted and reversed input', async () => {
  await check(Uint32Array.from({ length: 6000 }, (_, i) => i * 70_001));
  await check(Uint32Array.from({ length: 6000 }, (_, i) => (6000 - i) * 70_001));
});

test('only the first count elements move', async () => {
  await check(randomKeys(3000, 32), 500, 3000);
  await check(randomKeys(9000, 32), 6001, 9000);
  await check(randomKeys(64, 32), 1, 64);
  await check(randomKeys(64, 32), 0, 64);
});
