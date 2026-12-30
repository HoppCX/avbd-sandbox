// What the index and the caption say about siege-build.ts, which is fetched when somebody opens the scene.

import type { SceneDef } from '../types.ts';
import { late } from '../late.ts';
import { countOption } from './common.ts';

export const STONES = countOption('count', 'Stones', 600, 12_000, 1200);

export const siege: SceneDef = {
  id: 'siege',
  title: 'Siege',
  category: 'fracture',
  caption: 'A castle of loose stones, held up by nothing but weight and friction. It stands perfectly still until the first shot, and then gives way only where it is hit.',
  hint: 'Space looses a stone, A and D turn the engine, W and S throw farther or shorter. Or throw something yourself.',
  keys: ['w', 'a', 's', 'd', ' '],
  controls: { left: { x: { label: 'Turn', ends: ['left', 'right'] }, y: { label: 'Range', ends: ['shorter', 'farther'] } }, action: 'Loose a stone' },
  options: [STONES],
  ...late(() => import('./siege-build.ts')),
};
