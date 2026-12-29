import type { ExerciseInfo } from '../types.ts';

export const RIGHT_THREAD: ExerciseInfo = {
  id: 'ex-thread',
  title: 'The right thread',
  goal: 'Cut one thread, so that the red weight rings the bell',
  text: 'Six threads hold it. A stroke of the knife may part one thread and no more.',
  hint: 'Follow every thread from the wood to the weight, and ask what would take its place if it were gone.',
  tools: { cut: 3 },
  score: { of: 'moves', unit: ['cut', 'cuts'], three: 1, two: 2 },
  fits: ['curtain', 'pendulum'],
};
