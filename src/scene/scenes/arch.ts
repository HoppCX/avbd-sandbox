// A semicircular masonry arch with no joints at all: it stands because its stones press on each other.
//
// A wedge cannot be a box, so each voussoir is two thin boxes lying flush with its two radial faces. Neighbouring stones
// then meet face to face along the radial planes, exactly as cut stone does.

import { SceneBuilder, type Part } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import { floor, integerOption, paints, read } from './common.ts';

const STONES = integerOption('stones', 'Stones', 11, 31, 19);
const INNER = 2.6;
const THICKNESS = 0.5;
const DEPTH = 0.9;
const DENSITY = 2200;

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
    const middle = INNER + THICKNESS / 2;
    const slab = INNER * Math.sin(step) * 0.92;
    const volume = (step / 2) * ((INNER + THICKNESS) ** 2 - INNER ** 2) * DEPTH;

    for (let i = 0; i < n; i++) {
      const centre = (i + 0.5) * step;
      const at: [number, number, number] = [middle * Math.cos(centre), middle * Math.sin(centre), 0];
      const parts: Part[] = [1, -1].map((side) => {
        // side +1 is the face at the lower angle; the slab lies toward the inside of the stone from it.
        const face = centre - side * (step / 2 - gap / 2);
        const offset = (side * slab) / 2;
        return {
          shape: { type: 'box', half: [THICKNESS / 2, slab / 2, DEPTH / 2 - (side < 0 ? 0.0005 : 0)] },
          pos: [middle * Math.cos(face) - offset * Math.sin(face) - at[0], middle * Math.sin(face) + offset * Math.cos(face) - at[1], 0],
          rot: quat.fromAxisAngle([0, 0, 1], face),
        };
      });
      b.compound(parts, {
        at,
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
