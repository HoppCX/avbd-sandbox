// A sheet stretched in a frame, catching a shower of rigid bodies.

import { SceneBuilder, clothBending } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import { PIGMENT, floor, integerOption, onAction, paint, paints, read } from './common.ts';

const BODIES = integerOption('count', 'Bodies', 4, 300, 36);
const GRID = 41;
const SPAN = 5;
const HEIGHT = 1.6;

export const trampoline: SceneDef = {
  id: 'trampoline',
  title: 'Trampoline',
  category: 'soft',
  caption: 'A stiff sheet pinned around its edge catches balls, boxes and capsules and throws them back.',
  hint: 'Press Space to drop another ball, or slit the sheet with the knife.',
  keys: [' '],
  options: [BODIES],
  build(options) {
    const count = read(options, BODIES);
    const b = new SceneBuilder();
    const rng = createRng(61);
    floor(b);
    const sheet = paint(b, 'prussian', { roughness: 0.6, pattern: 5 });
    const frame = paint(b, 'vermilion', { roughness: 0.35, metalness: 0.5 });
    const mats = paints(b, ['ochre', 'blush', 'bone', 'verdigris', 'rose'], { roughness: 0.45, pattern: 5 });

    const step = SPAN / (GRID - 1);
    b.cloth({
      origin: [-SPAN / 2, HEIGHT, -SPAN / 2],
      u: [step, 0, 0],
      v: [0, 0, step],
      nx: GRID,
      ny: GRID,
      mass: 10,
      radius: 0.006,
      stretch: 20_000,
      shear: 7000,
      ...clothBending(0.02, step),
      bendDamping: 0.02,
      damping: 0.2,
      solid: true,
      material: sheet,
      friction: 0.6,
      pin: (i, j) => i === 0 || j === 0 || i === GRID - 1 || j === GRID - 1,
    });

    const anchor = b.anchorBody();
    for (const side of [-1, 1]) {
      const edge = (side * SPAN) / 2;
      b.visual(anchor, { type: 'capsule', radius: 0.07, halfLength: SPAN / 2 }, {
        pos: [edge, HEIGHT, 0], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: frame,
      });
      b.visual(anchor, { type: 'capsule', radius: 0.07, halfLength: SPAN / 2 }, {
        pos: [0, HEIGHT, edge], rot: quat.fromAxisAngle([0, 0, 1], Math.PI / 2), material: frame,
      });
      for (const other of [-1, 1]) {
        b.visual(anchor, { type: 'cylinder', radius: 0.06, halfLength: HEIGHT / 2 }, { pos: [edge, HEIGHT / 2, (other * SPAN) / 2], material: frame });
      }
    }

    const perSide = 4;
    const cell = 0.85;
    for (let n = 0; n < count; n++) {
      const at: Vec3 = [
        ((n % perSide) - (perSide - 1) / 2) * cell + rng.range(-0.1, 0.1),
        HEIGHT + 1.2 + Math.floor(n / (perSide * perSide)) * 0.75,
        ((Math.floor(n / perSide) % perSide) - (perSide - 1) / 2) * cell + rng.range(-0.1, 0.1),
      ];
      const options = {
        at,
        rot: quat.fromEuler(rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)),
        density: 250,
        friction: 0.5,
        material: rng.pick(mats),
      };
      const kind = n % 3;
      if (kind === 0) b.sphere(rng.range(0.18, 0.28), options);
      else if (kind === 1) b.box([rng.range(0.14, 0.2), 0.16, 0.18], options);
      else b.capsule(0.13, 0.17, options);
    }

    const balls = b.memory({ thrown: 0 });
    b.script(onAction((rt) => {
      const angle = ++balls.thrown * 2.4;
      rt.spawn({
        shape: { type: 'sphere', radius: 0.4 },
        pos: [Math.sin(angle) * 1.2, HEIGHT + 3.5, Math.cos(angle) * 1.2],
        density: 300,
        material: { color: [...PIGMENT.chalk], roughness: 0.3, pattern: 5 },
      });
    }));

    // Longer steps hand on the pull too slowly from thread to thread, and the sheet gives way to the floor.
    b.params({ substeps: 2, iterations: 8 });
    b.camera({ target: [0, 1.6, 0], distance: 10, yaw: 0.6, pitch: 0.4 });
    return b.build();
  },
};
