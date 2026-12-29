// Jointed figures tumbling down a flight of stairs.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import { floor, integerOption, paint, paints, read } from './common.ts';

const DOLLS = integerOption('count', 'Figures', 1, 80, 9);
const STEPS = 14;
const RISE = 0.26;
const RUN = 0.4;
const WIDTH = 4;

export const ragdolls: SceneDef = {
  id: 'ragdolls',
  title: 'Stairs',
  category: 'machines',
  caption: 'Figures of eleven bodies, with joints limited like elbows, knees and necks, falling down a staircase.',
  hint: 'Pick one up by a hand. Elbows and knees only bend one way.',
  options: [DOLLS],
  build(options) {
    const count = read(options, DOLLS);
    const b = new SceneBuilder();
    const rng = createRng(71);
    floor(b);
    const stone = paints(b, ['bone', 'chalk'], { roughness: 0.9, pattern: 3 });
    const skin = paints(b, ['blush', 'sienna'], { roughness: 0.7 });
    const shirt = paints(b, ['vermilion', 'verdigris', 'prussian', 'ochre', 'rose'], { roughness: 0.75 });
    const trousers = paint(b, 'charcoal', { roughness: 0.85 });

    const top = STEPS * RISE;
    for (let i = 0; i < STEPS; i++) {
      const height = top - i * RISE;
      b.box([WIDTH / 2, height / 2, RUN / 2], {
        at: [0, height / 2, -STEPS * RUN / 2 + (i + 0.5) * RUN],
        motion: 'static',
        friction: 0.3,
        material: stone[i % stone.length]!,
      });
    }
    const landing = -STEPS * RUN / 2 - 1.2;
    b.box([WIDTH / 2, top / 2, 1.2], { at: [0, top / 2, landing], motion: 'static', material: stone[0]! });

    const perRow = 4;
    for (let n = 0; n < count; n++) {
      const layer = Math.floor(n / perRow);
      b.ragdoll({
        at: [((n % perRow) - (perRow - 1) / 2) * 0.95, top + 0.15 + layer * 2.1, landing + 0.7 + rng.range(-0.15, 0.15)],
        rot: quat.fromEuler(rng.range(-0.5, 0.5), rng.range(0.15, 0.35), rng.range(-0.1, 0.1)),
        vel: [0, 0, rng.range(2, 2.8)],
        skin: rng.pick(skin),
        shirt: shirt[n % shirt.length]!,
        trousers,
      });
    }

    b.headroom(512);
    // The first row is in the picture from head to foot, and so is the floor where all of them end up.
    b.camera({ target: [0, 2.5, 0.3], distance: 13.5, yaw: 1.05, pitch: 0.26 });
    return b.build();
  },
};
