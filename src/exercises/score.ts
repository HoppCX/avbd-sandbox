import type { Notes, Outcome, Score } from './types.ts';

export function marksFor({ three, two }: Score, value: number): Outcome['marks'] {
  // What is printed with one decimal is also judged by it.
  const v = Math.round(value * 10) / 10;
  return v <= three ? 3 : v <= two ? 2 : 1;
}

/** "1 ball", "2 balls", "12.4 seconds" */
export function scoreText(score: Score, value: number): string {
  const text = score.of === 'seconds' ? value.toFixed(1) : String(Number(value.toFixed(1)));
  return `${text} ${score.unit[value === 1 && score.of !== 'seconds' ? 0 : 1]}`;
}

/**
 * Seconds for which something has been so without a break, for judges: "it has to stay there for three seconds". `key` is the place in the notes.
 */
export function lasting(notes: Notes, key: string, so: boolean, dt: number): number {
  const now = so ? Number(notes[key] ?? 0) + dt : 0;
  notes[key] = now;
  return now;
}
