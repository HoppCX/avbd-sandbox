// A semicircular masonry arch with no joints at all: it stands because its stones press on each other.
//
// A wedge cannot be a box, so each voussoir is two thin boxes lying flush with its two radial faces. Neighbouring stones
// then meet face to face along the radial planes, exactly as cut stone does.

import { SceneBuilder, type Part } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import { PIGMENT, floor, integerOption, onAction, paint, paints, read } from './common.ts';

const STONES = integerOption('stones', 'Stones', 11, 31, 19);
const INNER = 2.6;
const THICKNESS = 0.5;
const DEPTH = 0.9;
const DENSITY = 2200;

export const arch: SceneDef = {
  id: 'arch',
  title: 'Masonry arch',
  category: 'structures',
  caption: 'Wedge-shaped stones without mortar or joints. When the wooden centring sinks away, their own weight holds them up.',
  hint: 'Pull the red keystone out, or press Space to drop a weight on one side: the arch folds where a hinge opens.',
  keys: [' '],
  options: [STONES],
  build(options) {
    // An odd count puts a keystone at the crown.
    const n = read(options, STONES) | 1;
    const b = new SceneBuilder();
    const rng = createRng(21);
    floor(b);
    const mats = paints(b, [[0.74, 0.69, 0.6], [0.7, 0.64, 0.55], [0.78, 0.73, 0.64], [0.66, 0.6, 0.52]], { roughness: 0.9, pattern: 3 });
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

    // The centring touches nothing: it stands a hand's breadth below the stones, and what it shows is that they do not need it.
    const wood = paint(b, 'sienna', { roughness: 0.8, pattern: 1 });
    const BOARDS = 9;
    const rim = INNER - 0.1;
    const parts: Part[] = Array.from({ length: BOARDS }, (_, i) => {
      const a = ((i + 0.5) * Math.PI) / BOARDS, r = rim * Math.cos(Math.PI / (2 * BOARDS)) - 0.05;
      return { shape: { type: 'box', half: [0.05, rim * Math.sin(Math.PI / (2 * BOARDS)), DEPTH * 0.42] }, pos: [r * Math.cos(a), r * Math.sin(a), 0], rot: quat.fromAxisAngle([0, 0, 1], a) };
    });
    parts.push({ shape: { type: 'box', half: [rim - 0.2, 0.06, DEPTH * 0.36] }, pos: [0, 0.4, 0] });
    for (const side of [-1, 0, 1]) parts.push({ shape: { type: 'box', half: [0.06, side === 0 ? 1.0 : 0.72, DEPTH * 0.36] }, pos: [side * 1.35, side === 0 ? 1.4 : 1.12, 0] });
    const centring = b.compound(parts, { at: [0, 0, 0], motion: 'kinematic', friction: 0.2, material: wood });
    const drop = onAction((rt) => {
      rt.spawn({ shape: { type: 'box', half: [0.4, 0.4, 0.4] }, pos: [-1.5, 5.2, 0], density: 4000, material: { color: [...PIGMENT.prussian], roughness: 0.6, pattern: 3 } });
    });
    b.script((rt) => {
      if (rt.tick === 60) rt.setBodyVelocity(centring, [0, -0.9, 0]);
      else if (rt.tick === 60 + 200) rt.setBodyVelocity(centring, [0, 0, 0]);
      drop(rt);
    });

    b.params({ iterations: 20 });
    b.camera({ target: [0, 1.5, 0], distance: 9.5, yaw: 0.3, pitch: 0.12 });
    return b.build();
  },
};
