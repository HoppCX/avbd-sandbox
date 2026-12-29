import { describe, expect, it } from 'vitest';
import { FULL_SPAN, MEASURE, ticksFor, type Fitted, type Span } from '../../src/render/color.ts';
import { fitSpan } from '../../src/render/scale.ts';

const between = (from: number, to: number, n = 200): number[] => Array.from({ length: n }, (_, i) => from * (to / from) ** (i / (n - 1)));

describe('the span of a ramp', () => {
  it('covers what the scene has and little more', () => {
    for (const [mode, values] of [['load', between(300, 3000)], ['error', between(2e-6, 4e-5)]] as [Fitted, number[]][]) {
      const [from, to] = fitSpan(mode, values, null);
      const measured = values.map(MEASURE[mode]);
      const inside = measured.filter((v) => v >= from && v <= to).length;
      expect(inside).toBeGreaterThanOrEqual(0.9 * values.length);
      expect(to - from).toBeLessThan(measured.at(-1)! - measured[0]! + 1);
    }
  });

  it('ignores a few strays', () => {
    expect(fitSpan('load', [...between(5, 50), 1e6], null)).toEqual(fitSpan('load', between(5, 50), null));
  });

  it('stays where it is while the values still fit', () => {
    const first = fitSpan('load', between(5, 50), null);
    expect(fitSpan('load', between(5.5, 47), first)).toBe(first);
    expect(fitSpan('load', between(500, 5000), first)).not.toEqual(first);
    expect(fitSpan('load', between(9, 11), fitSpan('load', between(1, 3000), null))).not.toEqual(fitSpan('load', between(1, 3000), null));
  });

  it('keeps some width when all values are alike, and the full ramp when there are none', () => {
    const [from, to] = fitSpan('load', [40, 40, 40], null);
    expect(to - from).toBeGreaterThanOrEqual(2);
    expect(fitSpan('error', [], null)).toBe(FULL_SPAN.error);
  });
});

it('puts a few readable ticks on every ramp', () => {
  for (const mode of ['load', 'error'] as const) {
    const [least, most] = mode === 'load' ? [0, 16] : [-7, 0];
    for (let from = least; from < most; from += 0.5) {
      for (let to = from + (mode === 'load' ? 2 : 1); to <= most; to += 0.5) {
        const ticks = ticksFor(mode, [from, to] as Span);
        expect(ticks.length, `${mode} ${from} ${to}`).toBeGreaterThanOrEqual(2);
        expect(ticks.length, `${mode} ${from} ${to}`).toBeLessThanOrEqual(8);
        expect(ticks.every((t, i) => t.at >= 0 && t.at <= 1 && (i === 0 || t.at > ticks[i - 1]!.at))).toBe(true);
      }
    }
  }
  expect(ticksFor('error', [-5, -1]).map((t) => t.label)).toEqual(['10 µm', '100 µm', '1 mm', '10 mm', '100 mm']);
});
