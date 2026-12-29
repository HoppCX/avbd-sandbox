import type { ExerciseInfo } from '../types.ts';

export const DOMINOES: ExerciseInfo = {
  id: 'ex-dominoes',
  title: 'The gap in the row',
  goal: 'Close the gap, so that the row knocks the red ball down',
  text: 'Time stands still. Set the blue dominoes into the gap, then let it run and take your hands off. Perhaps you do not need them all.',
  hint: 'A domino reaches further than one thinks. None of the four is turned like another, and each has a place that suits it.',
  tools: { grab: Infinity },
  building: true,
  still: true,
  score: { of: 'value', unit: ['domino', 'dominoes'], three: 3, two: 4 },
  fits: ['domino', 'contraption'],
};
