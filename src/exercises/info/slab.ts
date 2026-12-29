import type { ExerciseInfo } from '../types.ts';

export const SLAB: ExerciseInfo = {
  id: 'ex-slab',
  title: 'Quick hands',
  goal: 'Knock the red slab out, and leave the others stacked',
  text: 'There are three balls. The blocks above may drop, but none of them may leave the pile.',
  hint: 'What is slow takes its neighbours along. Hold the button, and the ball gathers speed.',
  touch: 'What is slow takes its neighbours along. The longer your finger stays, the harder the ball flies.',
  tools: { throw: 3 },
  options: { throw: { speed: 14, mass: 4.5 } },
  score: { of: 'moves', unit: ['ball', 'balls'], three: 1, two: 2 },
  fits: ['stack', 'friction'],
};
