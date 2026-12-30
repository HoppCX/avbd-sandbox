import { describe, expect, it } from 'vitest';
import type { SceneDef } from '../../src/scene/types.ts';
import { energyUnit, figureLabel, formatClock, formatLength, formatMs, formatValue, gpuTotals, lengthUnit, scaleBar, subLabel, touchHint } from '../../src/ui/format.ts';

describe('formatValue', () => {
  it.each([
    [0, '0'], [1, '1'], [0.95, '0.95'], [9.81, '9.81'], [0.999, '0.999'], [1234.4, '1,234'], [100.5, '100.5'], [50_000, '50,000'],
    [1e6, '1e6'], [2.5e8, '2.5e8'], [1e-6, '1e\u22126'], [-3.2, '\u22123.2'], [Infinity, '\u221e'], [NaN, '\u2013'],
  ])('%d is %s', (v, text) => expect(formatValue(v)).toBe(text));
});

it('chooses metric prefixes', () => {
  expect(formatLength(0.0123)).toBe('12.3 mm');
  expect(formatLength(2.5)).toBe('2.5 m');
  expect(formatLength(4e-5)).toBe('40 \u00b5m');
  expect(lengthUnit(0).label).toBe('\u00b5m');
  expect(energyUnit(2500)).toEqual({ factor: 1e-3, label: 'kJ' });
});

it('formats durations', () => {
  expect(formatMs(3.456)).toBe('3.46');
  expect(formatMs(12.34)).toBe('12.3');
  expect(formatClock(67.9)).toBe('1:07');
});

it('separates solver time from collision detection, as the paper reports it', () => {
  const t = gpuTotals({ broadphase: 4, narrowphase: 2.3, coloring: 0.5, primal: 2, dual: 1 })!;
  expect(t.solver).toBeCloseTo(3.5);
  expect(t.total).toBeCloseTo(9.8);
  expect(gpuTotals(null)).toBeNull();
});

it('numbers our own scenes separately from the paper\u2019s figures', () => {
  const def = (id: string, figure?: string): SceneDef => ({ id, title: id, category: 'contact', caption: '', build: () => { throw new Error('not built'); }, ...(figure && { figure }) });
  const catalog = [def('a', 'Fig. 6'), def('b'), def('c', 'Fig. 1'), def('d')];
  expect(catalog.map((d) => figureLabel(d, catalog))).toEqual(['Fig. 6', 'Plate 1', 'Fig. 1', 'Plate 2']);
  expect(subLabel(2)).toBe('(c)');
});

describe('scaleBar', () => {
  it('picks the longest 1-2-5 length that fits', () => {
    expect(scaleBar(100, 110)).toEqual({ pixels: 100, label: '1 m' });
    expect(scaleBar(30, 110)).toEqual({ pixels: 60, label: '2 m' });
    expect(scaleBar(20, 100)).toEqual({ pixels: 100, label: '5 m' });
    expect(scaleBar(900, 110)?.label).toBe('10 cm');
    expect(scaleBar(20_000, 110)?.label).toBe('5 mm');
  });
  it('never exceeds its room', () => {
    for (let ppm = 1e-3; ppm < 1e6; ppm *= 1.37) expect(scaleBar(ppm, 110)!.pixels).toBeLessThanOrEqual(110.001);
  });
  it('is absent without a camera', () => {
    expect(scaleBar(0, 110)).toBeNull();
    expect(scaleBar(Infinity, 110)).toBeNull();
  });
});

it('speaks of the pad and the button to who has no keys', () => {
  expect(touchHint('Press Space to throw another.')).toBe('Press Act to throw another.');
  expect(touchHint('Space looses a stone, A and D turn the engine, W and S throw farther.')).toBe('Act looses a stone, left and right turn the engine, up and down throw farther.');
  expect(touchHint('Press Space, Space or Space. A and D steer.')).toBe('Press Act, Act or Act. Left and right steer.');
  expect(touchHint('W and S drive, A and D steer.')).toBe('Up and down drive, left and right steer.');
  const lever = { label: '', ends: ['', ''] } as const;
  expect(touchHint('W A S D drive, the arrow keys lift and tip, Space is there to brake in open space.', { left: { x: lever, y: lever }, right: { x: lever, y: lever }, action: 'Handbrake' }))
    .toBe('All directions on the left drive, all directions on the right lift and tip, Handbrake is there to brake in open space.');
  expect(touchHint('A and D slew. The up and down arrows hoist, and the space bar holds.', { left: { x: lever }, right: { y: lever }, action: 'Magnet' }))
    .toBe('Left and right on the left slew. Up and down on the right hoist, and Magnet holds.');
});
