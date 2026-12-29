// A tower of long blocks, three to a layer, each layer turned a quarter, and a slow finger that shows how to play.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import { floor, integerOption, paint, paints, read } from './common.ts';

const LAYERS = integerOption('layers', 'Layers', 6, 50, 18);
const LENGTH = 0.75;
const WIDTH = 0.25;
const HEIGHT = 0.15;

export const jenga: SceneDef = {
  id: 'jenga',
  title: 'Block tower',
  category: 'structures',
  caption: 'A tower that stands on friction alone. A rod eases the first block out of the middle; the rest is up to you.',
  hint: 'Drag another block out slowly. The lower ones grip harder, because they carry more.',
  options: [LAYERS],
  build(options) {
    const layers = read(options, LAYERS);
    const b = new SceneBuilder();
    const rng = createRng(31);
    floor(b, [0.72, 0.74, 0.7]);
    const mats = paints(b, ['ochre', [0.86, 0.68, 0.42], 'sienna', 'ochre', [0.86, 0.68, 0.42]], { roughness: 0.65, pattern: 1 });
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
    // The rod pushes the middle block of a layer that lies along x out to the far side, and then draws back.
    const chosen = 2 * Math.floor(layers / 4);
    const reach = 0.45;
    const rod = b.box([reach, 0.03, 0.03], {
      at: [-LENGTH / 2 - reach - 0.12, HEIGHT / 2 + chosen * (HEIGHT + 0.0004), 0], motion: 'kinematic', friction: 0.2, material: paint(b, 'vermilion', { roughness: 0.4 }),
    });
    b.script((rt) => {
      if (rt.tick === 45) rt.setBodyVelocity(rod, [0.35, 0, 0]);
      else if (rt.tick === 195) rt.setBodyVelocity(rod, [-0.5, 0, 0]);
      else if (rt.tick === 300) rt.setBodyVelocity(rod, [0, 0, 0]);
    });

    const height = layers * HEIGHT;
    b.params({ iterations: 15 });
    b.camera({ target: [0, height * 0.48, 0], distance: 2.4 + height * 1.55, yaw: 0.35, pitch: 0.14 });
    return b.build();
  },
};
