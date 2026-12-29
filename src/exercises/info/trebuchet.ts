import type { ExerciseInfo } from '../types.ts';

export const TREBUCHET: ExerciseInfo = {
  id: 'ex-trebuchet',
  title: 'The right weight',
  goal: 'Lay stones into the box, and shoot the red drum off its tower',
  text: 'Space or the button takes the trestle away, and the box falls. The more there is in it, the further the ball flies.',
  hint: 'Every stone is twice as heavy as the next smaller one. Try one alone and see where the ball comes down, then begin again.',
  tools: { grab: Infinity },
  keys: [' '],
  score: { of: 'moves', unit: ['move', 'moves'], three: 2, two: 4 },
  fits: ['trebuchet'],
};
