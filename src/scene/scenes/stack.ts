// Fig. 10: a stack whose boxes grow toward the top, so each one carries far more than its own weight.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { floor, integerOption, paints, read } from './common.ts';

const BOXES = integerOption('boxes', 'Boxes', 3, 9, 7);
const SMALLEST = 0.06;
const GROWTH = 1.7;
/** m. */
const DROP = 0.12;

export const stack: SceneDef = {
  id: 'stack',
  title: 'Growing stack',
  category: 'paper',
  figure: 'Fig. 10',
  caption: 'Every box is 1.7 times the size of the one below it. The smallest carries thousands of times its own weight: it gives a little at first, then climbs back.',
  hint: 'Lower the iterations to see how little the stack needs, or drag the big box off the top.',
  options: [BOXES],
  build(options) {
    const boxes = read(options, BOXES);
    const b = new SceneBuilder();
    floor(b, [0.75, 0.77, 0.79]);
    const mats = paints(b, ['plum', 'verdigris', 'bone', 'blush', 'prussian', 'sage', 'ochre', 'rose', 'slate'], { roughness: 0.7 });
    let y = 0;
    for (let i = 0; i < boxes; i++) {
      const half = SMALLEST * GROWTH ** i;
      // The last box arrives a moment later than the rest.
      y += half + (i === boxes - 1 ? DROP : 0.0005);
      b.box([half, half, half], { at: [0, y, 0], density: 500, material: mats[i % mats.length]!, friction: 0.7 });
      y += half;
    }
    b.params({ iterations: 20 });
    b.camera({ target: [0, y * 0.5, 0], distance: 1.5 + y * 1.6, yaw: 0.25, pitch: 0.08 });
    return b.build();
  },
};
