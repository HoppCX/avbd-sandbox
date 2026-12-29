// A semicircular masonry arch with no joints at all: it stands because its stones press on each other.
//
// Each voussoir is a convex hull with two radial faces, so neighbouring stones meet face to face, exactly as cut stone does.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import { floor, integerOption, paints, read } from './common.ts';

const STONES = integerOption('stones', 'Stones', 11, 31, 19);
const INNER = 2.6;
const THICKNESS = 0.5;
const DEPTH = 0.9;
const DENSITY = 2200;
const ARCS = 3;

export const arch: SceneDef = {
  id: 'arch',
  title: 'Masonry arch',
  category: 'structures',
  caption: 'Wedge-shaped stones with no mortar and no joints. Friction and their own weight hold the arch up.',
  hint: 'Pull the keystone down, or load one side until a hinge opens and the arch folds.',
  options: [STONES],
  build(options) {
    // An odd count puts a keystone at the crown.
    const n = read(options, STONES) | 1;
    const b = new SceneBuilder();
    const rng = createRng(21);
    floor(b);
    const mats = paints(b, ['bone', 'bone', 'chalk', 'ochre', 'sienna'], { roughness: 0.9, pattern: 3 });
    const keystone = paints(b, ['vermilion'], { roughness: 0.8, pattern: 3 })[0]!;

    const step = Math.PI / n;
    const gap = 0.0012 / INNER;
    const volume = (step / 2) * ((INNER + THICKNESS) ** 2 - INNER ** 2) * DEPTH;

    for (let i = 0; i < n; i++) {
      // The curve of a stone inside and outside is drawn with ARCS straight pieces.
      const points = Array.from({ length: ARCS + 1 }, (_, k) => i * step + gap / 2 + (k / ARCS) * (step - gap)).flatMap((angle) =>
        [INNER, INNER + THICKNESS].flatMap((radius) =>
          [-DEPTH / 2, DEPTH / 2].map((z): Vec3 => [radius * Math.cos(angle), radius * Math.sin(angle), z])));
      b.hull(points, {
        at: [0, 0, 0],
        mass: volume * DENSITY,
        friction: 0.8,
        material: i === (n - 1) / 2 ? keystone : rng.pick(mats),
      });
    }

    b.params({ iterations: 20 });
    b.camera({ target: [0, 1.5, 0], distance: 9.5, yaw: 0.3, pitch: 0.12 });
    return b.build();
  },
};
