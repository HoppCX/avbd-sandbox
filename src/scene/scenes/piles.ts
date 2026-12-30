// Fig. 3: rows of pyramids ploughed through by two spheres.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { countOption, floor, paint, paints, read, rollingSpin } from './common.ts';

const COUNT = countOption('count', 'Blocks', 2000, 200_000, 8000, 50_000);
const BASE = 6;
const PER_PYRAMID = (BASE * (BASE + 1) * (2 * BASE + 1)) / 6;

export const piles: SceneDef = {
  id: 'piles',
  title: 'Rows of pyramids',
  category: 'contact',
  figure: 'Fig. 3',
  caption: 'Rows of block pyramids and two heavy spheres rolling through them. Each pyramid stays put until something reaches it.',
  hint: 'Roll a ball of your own through what is left, or raise the count for a larger field.',
  options: [COUNT],
  build(options) {
    const target = read(options, COUNT);
    const b = new SceneBuilder();
    floor(b, [0.76, 0.71, 0.63]);
    const courses = paints(b, ['umber', 'sienna', 'oxblood', 'vermilion', 'ochre', 'bone'], { roughness: 0.8, pattern: 2 });

    const pyramids = Math.max(2, Math.round(target / PER_PYRAMID));
    const columns = Math.max(2, Math.round(Math.sqrt(pyramids * 0.8)));
    const rows = Math.ceil(pyramids / columns);
    const size = 0.4;
    const step = size + 0.01;
    const spacing = BASE * step + 0.7;
    const width = (columns - 1) * spacing;
    const depth = (rows - 1) * spacing;

    for (let p = 0; p < pyramids; p++) {
      const cx = (p % columns) * spacing - width / 2;
      const cz = -Math.floor(p / columns) * spacing;
      for (let k = 0; k < BASE; k++) {
        const n = BASE - k;
        for (let i = 0; i < n; i++) {
          for (let j = 0; j < n; j++) {
            b.box([size / 2, size / 2, size / 2], {
              at: [cx + (i - (n - 1) / 2) * step, size / 2 + k * (size + 0.0005), cz + (j - (n - 1) / 2) * step],
              material: courses[k]!,
              friction: 0.6,
              density: 800,
            });
          }
        }
      }
    }

    const radius = 1.6;
    const velocity: [number, number, number] = [0, 0, -16];
    const ball = paint(b, 'prussian', { roughness: 0.3, pattern: 5 });
    for (const side of [-1, 1]) {
      b.sphere(radius, {
        at: [side * Math.max(1.9, width / 4), radius + 0.01, spacing + radius + 0.6],
        vel: velocity,
        spin: rollingSpin(velocity, radius),
        density: 2500,
        material: ball,
      });
    }

    b.params({ iterations: 4 });
    b.headroom(512);
    const reach = Math.min(depth, 24);
    b.camera({ target: [0, 1, -reach * 0.24], distance: 15 + 0.58 * Math.max(Math.min(width, 40), reach), yaw: 0.72, pitch: 0.42 });
    return b.build();
  },
};
