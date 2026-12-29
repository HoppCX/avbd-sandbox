import type { ExerciseInfo } from '../types.ts';

export const ONE_BALL: ExerciseInfo = {
  id: 'ex-ball',
  title: 'One ball',
  goal: 'Knock all six blocks off the plinth',
  text: 'There are three balls. One is enough.',
  hint: 'Click to throw. The longer you hold the button, the harder the ball flies. What stands at the bottom is the last to go.',
  touch: 'Tap to throw. The longer your finger stays, the harder the ball flies. What stands at the bottom is the last to go.',
  tools: { throw: 3 },
  options: { throw: { speed: 14, mass: 24 } },
  score: { of: 'moves', unit: ['ball', 'balls'], three: 1, two: 2 },
  fits: ['demolition', 'wall'],
};
