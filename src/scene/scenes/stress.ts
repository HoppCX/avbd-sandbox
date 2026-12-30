// A plain field of N boxes falling into a walled yard, for measuring.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import { RAMP, countOption, floor, paint, read, shadeOf } from './common.ts';

const COUNT = countOption('count', 'Boxes', 1000, 200_000, 10_000, 50_000);
const CELL = 0.5;
const HALF = 0.17;

export const stress: SceneDef = {
  id: 'stress',
  title: 'Scaling test',
  category: 'scale',
  caption: 'As many boxes as you ask for, dropped into a walled yard, to measure what your graphics card can do.',
  hint: 'Open the measurements with M and raise the count. The slider is logarithmic.',
  options: [COUNT],
  build(options) {
    const count = read(options, COUNT);
    const b = new SceneBuilder();
    const rng = createRng(91);
    floor(b, [0.78, 0.76, 0.73]);
    const mats = Array.from({ length: 9 }, (_, i) => paint(b, shadeOf(RAMP.tide, 1 - Math.abs(i - 4) / 4), { roughness: 0.45 }));
    const kerb = paint(b, 'charcoal', { roughness: 0.8 });

    // A block about half as tall as it is wide.
    const side = Math.max(6, Math.ceil(Math.cbrt(2 * count)));
    const yard = (side * CELL) / 2 + 0.8;
    for (let n = 0; n < count; n++) {
      const layer = Math.floor(n / (side * side));
      // Alternate layers are offset so that the pile interlocks instead of staying in columns.
      const shift = (layer % 2) * 0.12 - 0.06;
      b.box([HALF, HALF, HALF], {
        at: [
          ((n % side) - (side - 1) / 2) * CELL + shift,
          0.6 + layer * CELL,
          ((Math.floor(n / side) % side) - (side - 1) / 2) * CELL + shift,
        ],
        density: 600,
        friction: 0.6,
        material: mats[(layer + rng.int(2)) % mats.length]!,
      });
    }
    for (const s of [-1, 1]) {
      b.box([0.15, 0.6, yard + 0.3], { at: [s * (yard + 0.15), 0.6, 0], motion: 'static', material: kerb });
      b.box([yard + 0.3, 0.6, 0.15], { at: [0, 0.6, s * (yard + 0.15)], motion: 'static', material: kerb });
    }

    b.params({ iterations: 6 });
    b.headroom(256);
    b.camera({ target: [0, 1.5, 0], distance: 4 + yard * 2.4, yaw: 0.65, pitch: 0.55 });
    return b.build();
  },
};
