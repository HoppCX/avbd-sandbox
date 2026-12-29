import type { ExerciseInfo } from '../types.ts';

export const GLASS: ExerciseInfo = {
  id: 'ex-glass',
  title: 'The glass ball',
  goal: 'Bring the glass ball across the gap to the red cushions',
  text: 'Three boards and three ropes lie ready, and every board is too short. Set and tie them while time stands still, then press play. A second later the gate opens, and the bridge has to hold without your hand.',
  hint: 'Nothing falls while time stands still, so look at every end that has nothing under it and ask what will carry it. A rope is drawn with the Link tool from an iron eye on a board to the beam.',
  tools: { grab: Infinity, link: 3 },
  options: { link: { kind: 'rope' } },
  building: true,
  still: true,
  score: { of: 'moves', unit: ['move', 'moves'], three: 5, two: 8 },
  fits: ['bridge', 'tensegrity'],
};
