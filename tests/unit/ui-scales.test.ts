import { describe, expect, it } from 'vitest';
import { linearScale, logScale, roundTo } from '../../src/ui/scales.ts';

describe('linearScale', () => {
  const s = linearScale(0, 1, 0.01);
  it('maps ends and middle, and clamps outside', () => {
    expect(s.position(0)).toBe(0);
    expect(s.position(1)).toBe(1);
    expect(s.position(7)).toBe(1);
    expect(s.value(0.5)).toBe(0.5);
    expect(s.value(-3)).toBe(0);
  });
  it('gives values a person would write', () => {
    for (let t = 0; t <= 1; t += 0.001) expect(String(s.value(t)).length).toBeLessThanOrEqual(4);
    expect(s.nudge(0.95, 1)).toBe(0.96);
    expect(s.nudge(0.3, -1)).toBe(0.29);
  });
  it('counts steps from the minimum', () => {
    expect(linearScale(0.5, 10.5, 1).value(0.1)).toBe(1.5);
  });
  it('reaches a maximum that is not a whole number of steps away', () => {
    expect(linearScale(0, 0.999, 0.001).value(1)).toBe(0.999);
  });
  it('spans negative ranges', () => {
    const g = linearScale(-10, 25, 0.01);
    expect(g.value(g.position(9.81))).toBeCloseTo(9.81, 6);
    expect(g.value(g.position(-3))).toBe(-3);
  });
});

describe('logScale', () => {
  it('puts the geometric mean in the middle', () => {
    expect(logScale(0.01, 100).position(1)).toBeCloseTo(0.5, 10);
    expect(logScale(0.01, 100).value(0.5)).toBe(1);
  });
  it('holds exactly zero at the left end when asked to', () => {
    const s = logScale(0.1, 1000, { zero: true });
    expect(s.value(0)).toBe(0);
    expect(s.position(0)).toBe(0);
    expect(s.position(0.1)).toBeGreaterThan(0);
    expect(s.value(s.position(10))).toBe(10);
    expect(s.nudge(0, 1)).toBe(0.1);
    expect(s.nudge(0.1, -1)).toBe(0);
  });
  it('steps through every small integer', () => {
    const s = logScale(1, 100, { integer: true });
    const seen: number[] = [];
    for (let v = 1; v < 12; v = s.nudge(v, 1)) seen.push(v);
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(s.nudge(5, -1)).toBe(4);
    expect(s.nudge(100, 1)).toBe(100);
    expect(s.nudge(1, -1)).toBe(1);
  });
  it('always moves in the direction asked, up to the end', () => {
    const s = logScale(1e2, 1e9);
    for (let v = 1e2, k = 0; v < 1e9; k++) {
      const next = s.nudge(v, 1);
      expect(next).toBeGreaterThan(v);
      expect(k).toBeLessThan(200);
      v = next;
    }
  });
});

it('roundTo leaves no binary dust', () => {
  expect(roundTo(0.1 + 0.2, 0.1)).toBe(0.3);
  expect(roundTo(1234.5678, 1)).toBe(1235);
});
