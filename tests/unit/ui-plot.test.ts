import { describe, expect, it } from 'vitest';
import { EMPTY_STATS, StatsHistory } from '../../src/app/state.ts';
import { logTicks, nearestSample, niceTicks, sampleAt, stacks, yRange, type PlotSeries } from '../../src/ui/plot.ts';

const series = (...y: number[]): PlotSeries => ({ x: y.map((_, i) => i), y, count: y.length, color: '' });

describe('ticks', () => {
  it('are round and inside the range', () => {
    expect(niceTicks(0, 10, 5)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(niceTicks(0.31, 1.02, 4)).toEqual([0.4, 0.6, 0.8, 1]);
    expect(niceTicks(-1, 1, 4)).toEqual([-1, -0.5, 0, 0.5, 1]);
    expect(niceTicks(0, 0.3, 3)).toEqual([0, 0.1, 0.2, 0.3]);
  });
  it('survive an empty range', () => expect(niceTicks(3, 3, 5)).toEqual([3]));
  it('are decades on log axes, thinned when crowded', () => {
    expect(logTicks(1e-3, 1, 5)).toEqual([1e-3, 1e-2, 1e-1, 1]);
    expect(logTicks(1e-6, 1, 4)).toHaveLength(4);
  });
});

describe('yRange', () => {
  it('starts linear axes at zero and rounds the top up', () => {
    expect(yRange([series(3, 7.2)], 'linear')).toEqual([0, 8]);
  });
  it('keeps small noise flat with a floor', () => {
    expect(yRange([series(1e-7, 2e-7)], 'linear', 1e-4)[1]).toBeCloseTo(1e-4);
    expect(yRange([series(0, 0)], 'linear')).toEqual([0, 1]);
  });
  it('includes negative values', () => {
    const [lo, hi] = yRange([series(-3, 4)], 'linear');
    expect(lo).toBeLessThanOrEqual(-3);
    expect(hi).toBeGreaterThanOrEqual(4);
  });
  it('spans whole decades on log axes, ignoring zeros and gaps', () => {
    expect(yRange([series(0, NaN, 0.004, 0.3)], 'log')).toEqual([1e-3, 1]);
    expect(yRange([series(0, 0)], 'log')).toEqual([1e-6, 1]);
    const [lo, hi] = yRange([series(1e-14, 0.5)], 'log');
    expect(Math.log10(hi / lo)).toBeCloseTo(6);
  });
  it('covers all series', () => expect(yRange([series(1), series(9)], 'linear')[1]).toBeGreaterThanOrEqual(9));
});

it('notices curves that hide each other', () => {
  const close = (a: number, b: number): boolean => Math.abs(a - b) < 0.1;
  expect(stacks([series(0, 1, 2, 3), series(5, 6, 7, 8), series(0, 1.05, 2, 3), series(0, 1, 2, 9)], close))
    .toEqual([{ place: 0, of: 3 }, { place: 0, of: 1 }, { place: 1, of: 3 }, { place: 2, of: 3 }]);
  expect(stacks([series(), series()], close)).toEqual([{ place: 0, of: 1 }, { place: 0, of: 1 }]);
});

it('finds the nearest sample', () => {
  const xs = [0, 1, 2, 5];
  expect(nearestSample(xs, 4, 1.4)).toBe(1);
  expect(nearestSample(xs, 4, 1.6)).toBe(2);
  expect(nearestSample(xs, 4, 99)).toBe(3);
  expect(nearestSample(xs, 4, -9)).toBe(0);
  expect(nearestSample(xs, 0, 1)).toBe(-1);
  expect(sampleAt(xs, [5, 6, 7, 8], 4, null)).toBe(8);
  expect(sampleAt(xs, [5, 6, 7, 8], 0, null)).toBeNaN();
});

describe('StatsHistory', () => {
  const at = (jointError: number, gpu: number | null) => ({ ...EMPTY_STATS, maxJointError: jointError, gpu: gpu === null ? null : { primal: gpu, dual: 1 } });
  it('keeps the newest samples in order across the wrap', () => {
    const h = new StatsHistory(4);
    for (let i = 0; i < 6; i++) h.push(i, at(i * 10, null));
    const t = new Float32Array(4);
    const y = new Float32Array(4);
    expect(h.read('jointError', t, y)).toBe(4);
    expect([...t]).toEqual([2, 3, 4, 5]);
    expect([...y]).toEqual([20, 30, 40, 50]);
    // A shorter destination receives the latest part.
    const short = new Float32Array(2);
    expect(h.read('jointError', short, new Float32Array(2))).toBe(2);
    expect([...short]).toEqual([4, 5]);
  });
  it('sums GPU phases, marks missing timings as gaps, and announces changes', () => {
    const h = new StatsHistory(4);
    const before = h.version.value;
    h.push(0, at(0, 2));
    h.push(1, at(0, null));
    const y = new Float32Array(4);
    h.read('gpuMs', new Float32Array(4), y);
    expect(y[0]).toBe(3);
    expect(y[1]).toBeNaN();
    expect(h.version.value).toBe(before + 2);
    h.clear();
    expect(h.length).toBe(0);
  });
});
