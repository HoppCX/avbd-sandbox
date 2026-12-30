import { describe, expect, it } from 'vitest';
import { REVEAL_SECONDS, arrivalAt, extentOf, remainder } from '../../src/render/reveal.ts';
import { SCENES, defaultOptions } from '../../src/scene/catalog.ts';

describe('the arrival of a scene', () => {
  it('knows how far every scene of the catalogue reaches', () => {
    for (const id of ['wall', 'domino', 'flag', 'mangle', 'cards']) {
      const def = SCENES.find((s) => s.id === id)!, scene = def.build(defaultOptions(def));
      const { origin, length, radius } = extentOf(scene);
      expect([...origin, length, radius].every(Number.isFinite)).toBe(true);
      expect(length).toBeGreaterThan(0.1);
      // The camera of a scene stands outside of it.
      expect(radius).toBeLessThan(scene.camera.distance * 1.5);
    }
  });

  it('is over on time, with everything as if it had never happened', () => {
    const extent = { origin: [0, 0, 0] as [number, number, number], length: 4, radius: 3 };
    const over = arrivalAt(REVEAL_SECONDS, extent, 10);
    expect(over).toEqual(arrivalAt(Infinity, extent, 10));
    expect(over.light).toBe(1);
    expect(arrivalAt(0, extent, 10).light).toBe(0);
    // The last piece has its full time.
    const [, latest, rate] = over.clock;
    expect(latest! + 1 / rate!).toBeCloseTo(REVEAL_SECONDS, 6);
  });

  it('lets the previous picture fade, and only that far', () => {
    expect(remainder(0)).toBe(1);
    expect(remainder(REVEAL_SECONDS)).toBe(0);
    expect(remainder(Infinity)).toBe(0);
  });
});
