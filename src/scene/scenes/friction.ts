// Fig. 11: identical blocks launched at the same speed with different friction coefficients.
//
// Pairs combine by geometric mean and the floor has friction 1, so a block's own coefficient is the square of the target.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { PIGMENT, floor, paint } from './common.ts';
import * as v3 from '../../math/vec.ts';

const BLOCKS = 10;
const SPEED = 7;

export const friction: SceneDef = {
  id: 'friction',
  title: 'Friction ramp',
  category: 'paper',
  figure: 'Fig. 11',
  caption: 'Ten blocks leave the line at 7 m/s with friction from 0.1 to 0.82. Each should stop after v\u00b2 / 2\u03bcg.',
  hint: 'The stopping points trace a curve: the slipperiest block travels about eight times as far as the grippiest.',
  build() {
    const b = new SceneBuilder();
    floor(b, [0.77, 0.78, 0.82], 1);
    const line = paint(b, 'charcoal', { roughness: 0.8 });
    for (let i = 0; i < BLOCKS; i++) {
      const mu = 0.1 + (0.72 * i) / (BLOCKS - 1);
      const t = i / (BLOCKS - 1);
      b.box([0.3, 0.2, 0.3], {
        at: [(i - (BLOCKS - 1) / 2) * 0.95, 0.2005, 8],
        vel: [0, 0, -SPEED],
        friction: mu * mu,
        material: paint(b, v3.lerp([...PIGMENT.verdigris], [...PIGMENT.vermilion], t), { roughness: 0.5 }),
      });
    }
    b.visual(b.anchorBody(), { type: 'box', half: [5, 0.002, 0.04] }, { pos: [0, 0.002, 8.5], material: line });
    b.camera({ target: [0, 0, -2], distance: 21, yaw: 0.75, pitch: 0.62 });
    return b.build();
  },
};
