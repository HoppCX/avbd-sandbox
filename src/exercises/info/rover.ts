import type { ExerciseInfo } from '../types.ts';

export const ROVER: ExerciseInfo = {
  id: 'ex-rover',
  title: 'Over the wall',
  goal: 'Drive the rover over the wall',
  text: 'Boards and crates lie ready for your hand. The rover does not heed it: W and S to drive, A and D to steer.',
  hint: 'The wheels climb a slope, but not a step as high as this. Mind how far apart they are, and take your hand away before you drive.',
  tools: { grab: Infinity },
  keys: ['w', 'a', 's', 'd'],
  score: { of: 'seconds', unit: ['second', 'seconds'], three: 50, two: 110 },
  fits: ['rover'],
};
