// A hanging curtain that can be torn or cut, with a few things to roll into it.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { floor, integerOption, onAction, paint, paints, read, rollingSpin, PIGMENT } from './common.ts';

const DETAIL = integerOption('columns', 'Vertices across', 20, 140, 72);
const WIDTH = 5.4;
const DROP = 3.4;
const TOP = 3.7;

export const curtain: SceneDef = {
  id: 'curtain',
  title: 'Curtain to cut',
  category: 'soft',
  caption: 'A curtain hung from rings. Its threads break when pulled too hard, and the knife parts them cleanly.',
  hint: 'Choose the cut tool and slice across the cloth. Space rolls a heavy ball through it.',
  keys: [' '],
  options: [DETAIL],
  build(options) {
    const columns = read(options, DETAIL);
    const b = new SceneBuilder();
    floor(b);
    const cloth = paint(b, 'oxblood', { roughness: 0.75, pattern: 5 });
    const brass = paint(b, 'ochre', { roughness: 0.3, metalness: 0.9 });
    const toys = paints(b, ['verdigris', 'bone', 'prussian'], { roughness: 0.5, pattern: 5 });

    const step = WIDTH / (columns - 1);
    const rows = Math.round(DROP / step) + 1;
    const rings = Math.max(4, Math.round(columns / 6));
    const hooks = new Set(Array.from({ length: rings }, (_, i) => Math.round((i * (columns - 1)) / (rings - 1))));
    b.cloth({
      origin: [-WIDTH / 2, TOP - (rows - 1) * step, 0],
      u: [step, 0, 0],
      v: [0, step, 0],
      nx: columns,
      ny: rows,
      mass: 3.5,
      radius: 0.45 * step,
      stretch: 4000,
      shear: 1200,
      bend: 40,
      damping: 0.08,
      tear: 90,
      material: cloth,
      pin: (i, j) => j === rows - 1 && hooks.has(i),
    });

    const anchor = b.anchorBody();
    b.visual(anchor, { type: 'capsule', radius: 0.035, halfLength: WIDTH / 2 + 0.2 }, {
      pos: [0, TOP + 0.09, 0], rot: [0, 0, Math.SQRT1_2, Math.SQRT1_2], material: brass,
    });
    for (const i of hooks) {
      b.visual(anchor, { type: 'torus', radius: 0.06, tube: 0.012 }, {
        pos: [-WIDTH / 2 + i * step, TOP + 0.055, 0], rot: [0, 0, Math.SQRT1_2, Math.SQRT1_2], material: brass,
      });
    }

    for (let row = 0; row < 3; row++) {
      for (let i = 0; i < 5 - row; i++) {
        b.box([0.18, 0.18, 0.18], { at: [-1 + (i + row * 0.5) * 0.4, 0.181 + row * 0.362, -1.2], density: 250, material: toys[(i + row) % toys.length]! });
      }
    }

    b.script(onAction((rt) => {
      const velocity: [number, number, number] = [0, 1.5, -9];
      rt.spawn({
        shape: { type: 'sphere', radius: 0.35 },
        pos: [0, 0.9, 3.5],
        linVel: velocity,
        angVel: rollingSpin(velocity, 0.35),
        density: 2000,
        material: { color: [...PIGMENT.bone], roughness: 0.3 },
      });
    }));

    b.camera({ target: [0, 1.8, 0], distance: 7.5, yaw: 0.35, pitch: 0.1 });
    return b.build();
  },
};
