import { afterAll, beforeAll, expect, test } from 'vitest';
import { compiled } from '../../src/gpu/compile.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { Scan, type ScanTarget } from '../../src/gpu/passes/scan.ts';
import { deviceErrors, storage, testDevice } from './helpers.ts';
import { random } from './rng.ts';

let device: GPUDevice;
let scan: Scan;
beforeAll(async () => { device = await testDevice(); scan = Scan.create(device); await compiled(device); });
afterAll(() => { expect(deviceErrors).toEqual([]); });

function run(record: (pass: GPUComputePassEncoder) => void): void {
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  record(pass);
  pass.end();
  device.queue.submit([encoder.finish()]);
}

function randomWords(n: number, seed: number, limit = 9): Uint32Array<ArrayBuffer> {
  const next = random(seed);
  return Uint32Array.from({ length: n }, () => Math.floor(next() * limit));
}

/** Expected buffer contents: exclusive sums inside [offset, offset + count), everything else untouched. */
function expected(input: Uint32Array, offset: number, count: number): Uint32Array {
  const out = input.slice();
  let sum = 0;
  for (let i = offset; i < offset + count; i++) { out[i] = sum; sum = (sum + input[i]!) >>> 0; }
  return out;
}

/** toEqual on a million elements is slow and prints a novel; this reports the first difference. */
function same(actual: Uint32Array, want: Uint32Array): void {
  expect(actual.length).toBe(want.length);
  const at = actual.findIndex((v, i) => v !== want[i]);
  expect(at === -1 ? 'equal' : `[${at}] = ${actual[at]}, expected ${want[at]}`).toBe('equal');
}

async function check(count: number, offset: number, tail: number, target?: (buffer: GPUBuffer) => Partial<ScanTarget>, encodeCount = count): Promise<void> {
  const input = randomWords(offset + count + tail, count + offset);
  const buffer = storage(device, input);
  const job = scan.job({ buffer, offset, capacity: Math.max(1, count), ...target?.(buffer) });
  run((pass) => job.encode(pass, encodeCount));
  same(new Uint32Array(await readBuffer(device, buffer, 0, input.byteLength)), expected(input, offset, count));
  job.destroy();
  buffer.destroy();
}

test.each([1, 2, 3, 255, 1023, 1024, 1025, 4097, 100_003])('scans %i elements', async (n) => { await check(n, 0, 0); });

test('three levels: more than 1024 * 1024 elements', async () => { await check(1024 * 1024 + 777, 5, 3); });

test('two million elements', async () => { await check(2_000_000, 0, 1); });

test('a sub-range at an unaligned word offset leaves its neighbours alone', async () => { await check(5000, 77, 1033); });

test('zero elements is a no-op', async () => { await check(0, 4, 4); });

test('sums wrap like u32 addition', async () => {
  const input = new Uint32Array([0xffffffff, 2, 0x80000000, 0x80000001, 0]);
  const buffer = storage(device, input);
  run((pass) => scan.job({ buffer, capacity: 5 }).encode(pass));
  expect([...new Uint32Array(await readBuffer(device, buffer, 0, input.byteLength))]).toEqual([0, 0xffffffff, 1, 0x80000001, 2]);
});

test('one job, shrinking and growing counts: totals of a larger scan do not leak into a smaller one', async () => {
  const capacity = 3 * 1024 * 1024 / 2, input = randomWords(capacity, 3);
  const buffer = storage(device, input);
  const job = scan.job({ buffer, capacity });
  for (const count of [capacity, 700, 9000, 1024 * 1024 + 1, 1]) {
    device.queue.writeBuffer(buffer, 0, input);
    run((pass) => job.encode(pass, count));
    same(new Uint32Array(await readBuffer(device, buffer, 0, input.byteLength)), expected(input, 0, count));
  }
});

test('encoding a job twice in one pass scans twice', async () => {
  const input = randomWords(3000, 9);
  const buffer = storage(device, input);
  const job = scan.job({ buffer, capacity: 3000 });
  run((pass) => { job.encode(pass); job.encode(pass); });
  same(new Uint32Array(await readBuffer(device, buffer, 0, input.byteLength)), expected(expected(input, 0, 3000), 0, 3000));
});

test.each([[0, 5000], [1, 5000], [1024, 5000], [4999, 5000], [6000, 5000], [900, 1000]])('GPU-side count %i with capacity %i', async (count, capacity) => {
  const input = randomWords(capacity + 40, count + 1);
  const buffer = storage(device, input);
  const counter = storage(device, new Uint32Array([123456, 7, count, 99]));
  const job = scan.job({ buffer, offset: 20, capacity, countFrom: { buffer: counter, word: 2 } });
  await compiled(device);
  run((pass) => job.encode(pass));
  same(new Uint32Array(await readBuffer(device, buffer, 0, input.byteLength)), expected(input, 20, Math.min(count, capacity)));
});

test('a count beyond the capacity is refused', () => {
  const job = scan.job({ buffer: storage(device, 64), capacity: 16 });
  expect(() => run((pass) => job.encode(pass, 17))).toThrow(RangeError);
});
