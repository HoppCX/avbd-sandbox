// What the index and the caption say about crane-build.ts, which is fetched when somebody opens the scene.

import type { SceneDef } from '../types.ts';
import { late } from '../late.ts';
import { integerOption } from './common.ts';

export const COURSES = integerOption('courses', 'Courses of the chimney', 4, 20, 17);

export const crane: SceneDef = {
  id: 'crane',
  title: 'Tower crane',
  category: 'machines',
  caption: 'A tower crane that nothing but its ballast keeps upright. Four ropes carry the magnet, and two more pull the trolley along the jib.',
  hint: 'The magnet is on, and the red line shows what is below it. Lower it onto the long stone, hoist, slew to the two piers until the line meets the cross, and let go with Space, which also switches it on again. The ball on the other side is for the chimney, and the striped iron is too heavy for the far end of the jib.',
  keys: ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', ' '],
  controls: {
    left: { x: { label: 'Slew', ends: ['left', 'right'] }, y: { label: 'Trolley', ends: ['in', 'out'] } },
    right: { y: { label: 'Hoist', ends: ['down', 'up'] } },
    action: 'Magnet on or off',
    triggers: 'right',
  },
  options: [COURSES],
  ...late(() => import('./crane-build.ts')),
};
