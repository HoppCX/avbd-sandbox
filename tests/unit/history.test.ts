// How the past is cut into pieces.
import { describe, expect, it } from 'vitest';
import { historyBudget, segmentTicks } from '../../src/gpu/history.ts';

const MB = 2 ** 20;

describe('segments of the past', () => {
  it('are short enough to be run again as a whole in a scene of ordinary size', () => {
    // The wall: 817 bodies, 2,390 joints, 2,300 manifolds.
    expect(segmentTicks(2390 * 24 + 2300 * 32, 817 * 9 + 75, 256 * MB)).toBe(8);
  });
  it('spend no more on the state of the solver than on the motion, if they can help it, in a large one', () => {
    expect(segmentTicks(36_000 * 32, 6000 * 9, 256 * MB)).toBe(22);
    expect(segmentTicks(100 * 32, 10_000 * 9, 256 * MB)).toBe(16);
    expect(segmentTicks(200_000 * 32, 6000 * 9, 256 * MB)).toBe(32);
  });
  it('get less memory on small adapters and phones', () => {
    const device = (maxBufferSize: number): GPUDevice => ({ limits: { maxBufferSize } }) as GPUDevice;
    expect(historyBudget(device(256 * MB))).toBeLessThan(historyBudget(device(4096 * MB)));
    expect(historyBudget(device(4096 * MB), { width: 430, height: 932 })).toBe(96 * MB);
  });
});
