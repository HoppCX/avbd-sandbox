import type { ExerciseInfo } from '../types.ts';

export const THREE_BLOCKS: ExerciseInfo = {
  id: 'ex-blocks',
  title: 'Three from the tower',
  goal: 'Take three blocks out, and let the tower stand',
  text: 'The red blocks on top have to stay up there.',
  hint: 'Pull slowly and straight, along the block. The wheel brings it closer.',
  touch: 'Pull slowly and straight, along the block. A second finger moves it closer or away.',
  tools: { grab: Infinity },
  score: { of: 'seconds', unit: ['second', 'seconds'], three: 30, two: 60 },
  fits: ['jenga'],
};
