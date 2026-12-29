import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sizer, effort, rounded, sizeOption } from '../../src/app/sizing.ts';
import { SCENES } from '../../src/scene/catalog.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';

const def = (id: string) => SCENES.find((s) => s.id === id)!;
const pile = def('pile'), option = sizeOption(pile)!;
const PILE = { ...DEFAULT_PARAMS, iterations: 4 };

/** What a card does that needs `ms` for a tick of 10,000 blocks at four iterations. */
function card(ms: number): Sizer {
  const sizer = new Sizer();
  sizer.learn(10_000, PILE, ms);
  return sizer;
}

describe('the size of a scene', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is left to the scene while nothing is known', () => {
    expect(new Sizer().choose(pile, option, 3)).toBeNull();
    expect(card(3).choose(def('wall'), def('wall').options![0]!, 3)).toBeNull();
  });

  it('grows with the graphics card, within what the scene allows', () => {
    const sizes = [100, 20, 6, 3, 1, 0.1].map((ms) => card(ms).choose(pile, option, 3)!);
    expect(sizes).toEqual(sizes.toSorted((a, b) => a - b));
    expect(sizes[0]).toBe(option.min);
    expect(sizes.at(-1)).toBe(option.auto);
    expect(sizes[2]).toBeGreaterThan(8000);
    expect(sizes[2]).toBeLessThanOrEqual(10_000);
  });

  it('leaves room for a picture that takes long, and counts what is there besides the bodies', () => {
    expect(card(3).choose(pile, option, 12)!).toBeLessThan(card(3).choose(pile, option, 2)!);
    // A scene that is solved twice gets half as many.
    expect(card(3).choose(pile, option, 3, 2)! / card(3).choose(pile, option, 3)!).toBeCloseTo(0.5, 1);
    // Its sheet has 10,000 vertices, whatever falls on it.
    const rain = def('clothrain');
    expect(card(6).choose(rain, sizeOption(rain)!, 3)).toBe(sizeOption(rain)!.min);
  });

  it('is a round number', () => {
    expect([1234, 23_418, 999, 40_000].map(rounded)).toEqual([1200, 23_000, 990, 40_000]);
  });

  it('is remembered for the same graphics card only', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    const first = new Sizer();
    first.attach('Card A');
    first.learn(10_000, PILE, 3);
    const again = new Sizer(), other = new Sizer();
    again.attach('Card A');
    other.attach('Card B');
    expect(again.choose(pile, option, 3)).toBe(first.choose(pile, option, 3));
    expect(other.known).toBe(false);
  });

  it('believes a dozing card only when it is faster than thought', () => {
    const sizer = card(3), before = sizer.choose(pile, option, 3)!;
    for (let i = 0; i < 200; i++) sizer.learn(10_000, PILE, 5); // could do better, but there is no hurry
    expect(sizer.choose(pile, option, 3)).toBe(before);
    for (let i = 0; i < 200; i++) sizer.learn(10_000, PILE, 1.5);
    expect(sizer.choose(pile, option, 3)!).toBeGreaterThan(1.8 * before);
  });

  it('may be chosen for every scene that asks for it, in reasonable numbers', () => {
    const sized = SCENES.filter(sizeOption);
    expect(sized.length).toBeGreaterThan(3);
    for (const s of sized) {
      const o = sizeOption(s)!;
      expect(o.auto).toBeGreaterThan(o.value);
      expect(o.auto).toBeLessThanOrEqual(o.max);
      expect(effort({ ...DEFAULT_PARAMS, ...s.build({ [o.id]: o.min }).params })).toBeGreaterThan(0);
    }
  });
});
