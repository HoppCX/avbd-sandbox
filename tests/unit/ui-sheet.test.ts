import { describe, expect, it, vi } from 'vitest';

// Both ask at once how large the screen is.
vi.stubGlobal('window', { matchMedia: () => ({ matches: true, addEventListener: () => undefined }) });
const { readingTime } = await import('../../src/ui/caption.ts');
const { restAt, restingHeights } = await import('../../src/ui/sheet.tsx');

describe('sheets on small screens', () => {
  it('rest shut, at the height they open with, and at the height of what they hold', () => {
    expect(restingHeights(400, 900, 620)).toEqual([0, 400, 620]);
    expect(restingHeights(400, 560, 620)).toEqual([0, 400, 560]);
    // Short ones have all of it on show from the start.
    expect(restingHeights(180, 180, 620)).toEqual([0, 180]);
  });
  it('go where a slow hand leaves them, and further with a flick', () => {
    const stops = [0, 400, 620];
    expect(restAt(stops, 430, 0)).toBe(400);
    expect(restAt(stops, 560, 0)).toBe(620);
    expect(restAt(stops, 440, 900)).toBe(620);
    expect(restAt(stops, 600, -900)).toBe(400);
    expect(restAt(stops, 380, -1500)).toBe(0);
  });
  it('do not come back once they are well on their way down', () => {
    expect(restAt([0, 400, 620], 290, -20)).toBe(0);
    expect(restAt([0, 400, 620], 290, 0)).toBe(400);
  });
});

it('gives a longer caption more time, within reason', () => {
  expect(readingTime('')).toBeLessThan(readingTime('Bricks joined by constraints that snap above a set force.'));
  expect(readingTime('x'.repeat(1000))).toBe(12_000);
});
