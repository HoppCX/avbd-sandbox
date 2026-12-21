// A hopper full of mixed blocks that drains through its throat into a tray.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import { countOption, floor, paint, paints, read } from './common.ts';

const COUNT = countOption('count', 'Blocks', 500, 60_000, 3000);

const THROAT = 0.55;
const MOUTH = 2.6;
const BOTTOM = 1.6;
const TOP = 3.8;
const PLATE = 0.1;

export const avalanche: SceneDef = {
  id: 'avalanche',
  title: 'Hopper',
  category: 'scale',
  caption: 'Thousands of mixed blocks jam, arch and pour through the throat of a square hopper.',
  hint: 'Throw a ball into the hopper to break an arch over the throat.',
  options: [COUNT],
  build(options) {
    const count = read(options, COUNT);
    const b = new SceneBuilder();
    const rng = createRng(81);
    floor(b);
    const hopper = paint(b, 'slate', { roughness: 0.45, metalness: 0.5 });
    const tray = paint(b, 'umber', { roughness: 0.8, pattern: 1 });
    const mats = paints(b, ['vermilion', 'ochre', 'bone', 'verdigris', 'prussian', 'blush'], { roughness: 0.6 });

    const slope = Math.atan2(TOP - BOTTOM, MOUTH - THROAT);
    const length = Math.hypot(TOP - BOTTOM, MOUTH - THROAT);
    // Plate centres sit half a thickness outside the inner surface.
    const out = (THROAT + MOUTH) / 2 + (Math.sin(slope) * PLATE) / 2;
    const y = (BOTTOM + TOP) / 2 - (Math.cos(slope) * PLATE) / 2;
    for (const side of [-1, 1]) {
      b.box([length / 2, PLATE / 2, MOUTH], {
        at: [side * out, y, 0], rot: quat.fromAxisAngle([0, 0, 1], side * slope), motion: 'static', friction: 0.35, material: hopper,
      });
      b.box([MOUTH, PLATE / 2, length / 2], {
        at: [0, y, side * out], rot: quat.fromAxisAngle([1, 0, 0], -side * slope), motion: 'static', friction: 0.35, material: hopper,
      });
      b.box([0.1, 0.25, 3.2], { at: [side * 3.3, 0.25, 0], motion: 'static', material: tray });
      b.box([3.2, 0.25, 0.1], { at: [0, 0.25, side * 3.3], motion: 'static', material: tray });
    }

    const cell = 0.24;
    const perSide = Math.min(20, Math.max(10, Math.round(Math.cbrt(count) * 1.1)));
    for (let n = 0; n < count; n++) {
      const half: Vec3 = [rng.range(0.06, 0.11), rng.range(0.06, 0.11), rng.range(0.06, 0.11)];
      b.box(half, {
        at: [
          ((n % perSide) - (perSide - 1) / 2) * cell,
          TOP + 0.3 + Math.floor(n / (perSide * perSide)) * cell,
          ((Math.floor(n / perSide) % perSide) - (perSide - 1) / 2) * cell,
        ],
        density: 800,
        friction: 0.45,
        material: rng.pick(mats),
      });
    }

    b.headroom(512);
    b.camera({ target: [0, 2.2, 0], distance: 12, yaw: 0.65, pitch: 0.42 });
    return b.build();
  },
};
