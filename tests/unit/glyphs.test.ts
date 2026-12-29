// Words as numbers, and letters as something bricks can be laid by.
import { describe, expect, it } from 'vitest';
import { decodeHash, encodeHash, snap } from '../../src/app/hash.ts';
import { LAST_WORD, WORD_LENGTH, measure, numberToWord, slice, wordToNumber, writable } from '../../src/scene/glyphs.ts';
import { letters } from '../../src/scene/scenes/letters.ts';

const ALL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!\u2665';

describe('words as numbers', () => {
  it('come back as they were, up to the longest', () => {
    for (const word of ['A', 'AVBD', 'HAPPY 2027', 'I \u2665 YOU!', ' ', '\u2665'.repeat(WORD_LENGTH)]) expect(numberToWord(wordToNumber(word))).toBe(word);
    expect(Number.isSafeInteger(LAST_WORD)).toBe(true);
    expect(numberToWord(0)).toBe('');
    expect(numberToWord(1e300)).toBe('\u2665'.repeat(WORD_LENGTH));
  });
  it('take what can be written from what is typed', () => {
    expect(writable('i <3 you, all of you')).toBe('I \u2665 YOU AL');
    expect(writable('\u00e9t\u00e9, Spa\u00df?')).toBe('ETE SPASS');
  });
  it('are written out in links', () => {
    const word = wordToNumber('I \u2665 2027!');
    const link = encodeHash({ scene: 'letters', options: { word, strength: 20 }, params: {}, camera: null, compare: null }, ['word']);
    expect(link).toBe('#scene=letters&w.word=I-*-2027!&o.strength=20');
    expect(decodeHash(link).options).toEqual({ word, strength: 20 });
    expect(snap(letters.options![0]!, word)).toBe(word);
  });
});

describe('letters', () => {
  it.each([...ALL])('%s is solid in every course, stands on the ground and hangs together', (sign) => {
    const courses = Array.from({ length: 17 }, (_, i) => slice(sign, (i + 0.5) / 17));
    courses.forEach((intervals, i) => {
      expect(intervals.length, `course ${i}`).toBeGreaterThan(0);
      for (const [from, to] of intervals) expect(to - from).toBeGreaterThan(0.03);
      expect(intervals[0]![0]).toBeGreaterThanOrEqual(0);
      expect(intervals.at(-1)![1]).toBeLessThanOrEqual(measure(sign) + 0.01);
    });
    // Whatever a course adds rests on the one below or meets one above that does.
    const scene = letters.build({ word: wordToNumber(sign), strength: 45 });
    const linked = new Map<number, number>();
    const root = (i: number): number => { const up = linked.get(i); return up === undefined || up === i ? i : root(up); };
    for (const j of scene.joints) linked.set(root(j.bodyA), root(j.bodyB));
    const roots = new Set(scene.bodies.flatMap((b, i) => (b.motion === 'dynamic' ? [root(i)] : [])));
    expect(roots.size).toBe(1);
  });
});
