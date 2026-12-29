// What the index and the caption say about walker-build.ts, which is fetched when somebody opens the scene.

import type { SceneDef } from '../types.ts';
import { late } from '../late.ts';
import { integerOption } from './common.ts';

export const HERD = integerOption('herd', 'Animals', 1, 6, 3);

export const walker: SceneDef = {
  id: 'walker',
  title: 'Beach animals',
  category: 'showpieces',
  caption: 'Every leg is a loop of rods that turns the circle of a crank into a level step, in the proportions Theo Jansen found for his animals of the beach. The big one runs on 110 hinges.',
  hint: 'W and S set the pace, A and D steer. Put something in their way, or cut a rod with the knife.',
  keys: ['w', 'a', 's', 'd'],
  options: [HERD],
  ...late(() => import('./walker-build.ts')),
};
