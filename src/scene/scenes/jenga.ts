// A tower of long blocks, three to a layer, each layer turned a quarter.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import { floor, integerOption, paints, read } from './common.ts';

const LAYERS = integerOption('layers', 'Layers', 6, 50, 18);
const LENGTH = 0.75;
const WIDTH = 0.25;
const HEIGHT = 0.15;

export const jenga: SceneDef = {
  id: 'jenga',
  title: 'Block tower',
  category: 'structures',
  caption: 'A tumbling-blocks tower that stands on friction alone. Each block can be worked loose.',
  hint: 'Drag a middle block out slowly. Blocks higher up grip harder because they carry more.',
  options: [LAYERS],
  build(options) {
    const layers = read(options, LAYERS);
    const b = new SceneBuilder();
    const rng = createRng(31);
    floor(b, [0.72, 0.74, 0.7]);
    const mats = paints(b, ['ochre', 'bone', 'sienna', 'ochre', 'bone'], { roughness: 0.65, pattern: 1 });
    for (let layer = 0; layer < layers; layer++) {
      const along = layer % 2 === 0;
      const half: Vec3 = along ? [LENGTH / 2, HEIGHT / 2, WIDTH / 2 - 0.0015] : [WIDTH / 2 - 0.0015, HEIGHT / 2, LENGTH / 2];
      const y = HEIGHT / 2 + layer * (HEIGHT + 0.0004);
      for (let i = -1; i <= 1; i++) {
        b.box(half, {
          at: along ? [0, y, i * WIDTH] : [i * WIDTH, y, 0],
          density: 650,
          friction: [0.55, 0.45],
          material: rng.pick(mats),
        });
      }
    }
    const height = layers * HEIGHT;
    b.params({ iterations: 15 });
    b.camera({ target: [0, height * 0.48, 0], distance: 2.4 + height * 1.55, yaw: 0.7, pitch: 0.18 });
    return b.build();
  },
};
