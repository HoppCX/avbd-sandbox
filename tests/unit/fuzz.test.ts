// A short run of the player in fuzz.ts. When a seed fails, shrink() finds the few bodies and actions it needs; such a case belongs in avbd-throws.test.ts.
import { describe, expect, it } from 'vitest';
import { judge, playFuzz, randomCase, shrink } from './fuzz.ts';

describe('random scenes with random actions', () => {
  for (let from = 1; from <= 31; from += 10) {
    it(`seeds ${from} to ${from + 9}`, () => {
      for (let seed = from; seed < from + 10; seed++) expect(judge(playFuzz(randomCase(seed))), `seed ${seed}`).toBeNull();
    }, 120_000);
  }

  // At their ends the sliders may make the solver a poor one, not one that throws bodies out of the world.
  it('sliders at their ends', () => {
    for (let seed = 1020; seed < 1032; seed++) {
      const report = playFuzz(randomCase(seed, true));
      expect(report.finite, `seed ${seed}`).toBe(true);
      expect(report.maxSpeed, `seed ${seed}`).toBeLessThan(300);
    }
  }, 120_000);

  it('single precision', () => {
    for (let seed = 101; seed <= 105; seed++) expect(judge(playFuzz(randomCase(seed), { order: 'color', precision: 'f32' })), `seed ${seed}`).toBeNull();
  }, 120_000);
});

it('shrink keeps what a failure needs', () => {
  const c = randomCase(3);
  const heavy = c.bodies.length - 1;
  c.bodies[heavy]!.density = 12_345;
  const small = shrink(c, (k) => k.bodies.some((b) => b.density === 12_345));
  expect(small.bodies).toHaveLength(1);
  expect(small.actions).toHaveLength(0);
  expect(small.links).toHaveLength(0);
});
