// What the index and the caption say about amphora-build.ts, which is fetched when somebody opens the scene.

import type { SceneDef } from '../types.ts';
import { late } from '../late.ts';
import { integerOption } from './common.ts';

export const SHERDS = integerOption('sherds', 'Sherds', 60, 400, 170);
export const STRENGTH = { id: 'strength', label: 'Strength of the clay (kPa)', min: 100, max: 1000, step: 10, value: 300 };
export const MARBLES = integerOption('marbles', 'Marbles', 0, 190, 150);

export const amphora: SceneDef = {
  id: 'amphora',
  title: 'Broken amphora',
  category: 'fracture',
  caption: 'A clay jar full of glass marbles, glued together from sherds. A wooden ball bounces off. An iron one does not, and every crack that opens is one between two sherds.',
  hint: 'Press Space to throw another iron ball. With stronger clay the jar falls off its plinth almost whole.',
  keys: [' '],
  controls: { action: 'Throw an iron ball' },
  options: [SHERDS, STRENGTH, MARBLES],
  ...late(() => import('./amphora-build.ts')),
};
