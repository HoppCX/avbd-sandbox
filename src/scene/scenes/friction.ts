// Fig. 11: identical blocks launched at the same speed with different friction coefficients.
//
// Pairs combine by geometric mean and the floor has friction 1, so a block's own coefficient is the square of the target.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { PIGMENT, floor, paint } from './common.ts';
import * as v3 from '../../math/vec.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';

const BLOCKS = 10;
const SPEED = 7;
const HALF = 0.3;
const GRAVITY = -DEFAULT_PARAMS.gravity[1];
/** Where the middles of the blocks are at the start. */
const START = 8;

export const friction: SceneDef = {
  id: 'friction',
  title: 'Sliding blocks',
  category: 'paper',
  figure: 'Fig. 11',
  caption: 'Ten blocks leave the line at 7 m/s with friction from 0.1 to 0.82. The red marks are where v\u00b2 / 2\u03bcg says that each should stop.',
  hint: 'The slipperiest block slides for seven seconds. All of them stop 6 cm short of their marks: that is how far they get in half a time step.',
  build() {
    const b = new SceneBuilder();
    floor(b, [0.77, 0.78, 0.82], 1);
    const line = paint(b, 'charcoal', { roughness: 0.8 }), mark = paint(b, 'vermilion', { roughness: 0.8 });
    for (let i = 0; i < BLOCKS; i++) {
      const mu = 0.1 + (0.72 * i) / (BLOCKS - 1);
      const t = i / (BLOCKS - 1), x = (i - (BLOCKS - 1) / 2) * 0.95;
      b.box([HALF, 0.2, HALF], {
        at: [x, 0.2005, START],
        vel: [0, 0, -SPEED],
        friction: mu * mu,
        material: paint(b, v3.lerp([...PIGMENT.verdigris], [...PIGMENT.vermilion], t), { roughness: 0.5 }),
      });
      // Under the leading edge of a block that has stopped where it should.
      const stop = START - SPEED ** 2 / (2 * mu * GRAVITY) - HALF;
      b.visual(b.anchorBody(), { type: 'box', half: [0.4, 0.002, 0.045] }, { pos: [x, 0.002, stop - 0.045], material: mark });
    }
    b.visual(b.anchorBody(), { type: 'box', half: [5, 0.002, 0.04] }, { pos: [0, 0.002, START + 0.5], material: line });
    // From the side: they set off at the left and come to rest one after the other on the way to the right.
    b.camera({ target: [0, 0, -4.6], distance: 26, yaw: 1.3, pitch: 0.5 });
    return b.build();
  },
};
