// What the index and the caption say about table-build.ts, which is fetched when somebody opens the scene.

import type { SceneDef, SceneOption } from '../types.ts';
import { late } from '../late.ts';
import { integerOption } from './common.ts';

export const SPEED: SceneOption = { id: 'speed', label: 'Pull, m/s', min: 0.3, max: 12, step: 0.1, value: 8, scale: 'log' };
export const GUESTS = integerOption('guests', 'Guests', 2, 6, 4);

export const table: SceneDef = {
  id: 'table',
  title: 'Tablecloth pull',
  category: 'soft',
  caption: 'Dinner is laid, and somebody pulls the cloth away. Pull fast, and friction has no time to take the dishes along. Pull slowly, and it has.',
  hint: 'Space pulls the cloth, and once it is gone lets the chandelier down on what is left. At a speed of 1 everything comes along. Or take the rod in the hem and try your own hand.',
  keys: [' '],
  controls: { action: 'Pull the cloth' },
  options: [SPEED, GUESTS],
  ...late(() => import('./table-build.ts')),
};
