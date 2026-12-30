// What the index and the caption say about contraption-build.ts, which is fetched when somebody opens the scene.

import type { SceneDef } from '../types.ts';
import { late } from '../late.ts';
import { countOption } from './common.ts';

export const BALLS = countOption('count', 'Balls in the tower', 60, 3000, 400);

export const contraption: SceneDef = {
  id: 'contraption',
  title: 'Chain reaction',
  category: 'machines',
  caption: 'One push on a marble, and eight stages set each other off until a trebuchet brings down a crate of balls. On the way, chain links of 150 grams carry 120 kilograms of iron.',
  hint: 'The marble is pushed after a second and a half, or with Space, which then sends more marbles down. Take a part away and see where it stops.',
  keys: [' '],
  controls: { action: 'Send another marble' },
  options: [BALLS],
  ...late(() => import('./contraption-build.ts')),
};
