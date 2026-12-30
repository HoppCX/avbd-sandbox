// Fig. 6: a tower of playing cards held up by friction, with a ball to knock it down.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneRuntime } from '../types.ts';
import * as quat from '../../math/quat.ts';
import { PIGMENT, floor, integerOption, onAction, paint, read } from './common.ts';

const LEVELS = integerOption('levels', 'Levels', 3, 14, 9);

const LENGTH = 0.6;
const THICKNESS = 0.012;
const WIDTH = 0.4;
const LEAN = 0.3;
const PITCH = 0.5;
const GAP = 0.001;

export const cards: SceneDef = {
  id: 'cards',
  title: 'Card tower',
  category: 'contact',
  figure: 'Fig. 6',
  caption: 'Thin, light cards stand only by friction, at 5 substeps of 5 iterations. A ball thrown in from the side knocks the tower down.',
  hint: 'The ball is thrown after three and a half seconds. Press Space to throw another.',
  keys: [' '],
  controls: { action: 'Throw a ball' },
  options: [LEVELS],
  build(options) {
    const levels = read(options, LEVELS);
    const b = new SceneBuilder();
    floor(b, [0.82, 0.74, 0.7], 0.9);
    const leaning = paint(b, 'oxblood', { roughness: 0.55 });
    const flat = paint(b, 'bone', { roughness: 0.55 });
    const card = { friction: 0.9, density: 200 };

    const rise = LENGTH * Math.cos(LEAN) + THICKNESS * Math.sin(LEAN);
    // Half the distance between the two feet of an A: the inner top corners come within a millimetre of each other.
    const spread = (LENGTH * Math.sin(LEAN) + THICKNESS * Math.cos(LEAN) + GAP) / 2;
    const storey = rise + THICKNESS + 3 * GAP;

    for (let level = 0; level < levels; level++) {
      const frames = levels - level;
      const base = level * storey;
      const x = (i: number): number => (i - (frames - 1) / 2) * PITCH;
      for (let i = 0; i < frames; i++) {
        for (const side of [-1, 1]) {
          b.box([THICKNESS / 2, LENGTH / 2, WIDTH / 2], {
            ...card,
            at: [x(i) + side * spread, base + GAP + rise / 2, 0],
            rot: quat.fromAxisAngle([0, 0, 1], side * LEAN),
            material: leaning,
          });
        }
      }
      for (let i = 0; i + 1 < frames; i++) {
        b.box([PITCH / 2 - GAP, THICKNESS / 2, WIDTH / 2], {
          ...card,
          at: [(x(i) + x(i + 1)) / 2, base + rise + 2 * GAP + THICKNESS / 2, 0],
          material: flat,
        });
      }
    }

    const throwBall = (rt: SceneRuntime): void => {
      rt.spawn({
        shape: { type: 'sphere', radius: 0.2 },
        // Along the row, into the end frame. A ball that comes at a frame face-on slips between its two cards.
        pos: [((levels - 1) / 2) * PITCH + 2.5, 0.5, 0],
        linVel: [-7, 0.8, 0],
        density: 900,
        friction: 0.6,
        material: { color: [...PIGMENT.blush], roughness: 0.3 },
      });
    };
    const manual = onAction(throwBall);
    b.script((rt) => {
      if (rt.tick === 210) throwBall(rt);
      manual(rt);
    });

    const height = levels * storey;
    b.params({ substeps: 5, iterations: 5 });
    b.camera({ target: [0, height * 0.4, 0], distance: 2.6 + height * 1.85, yaw: -0.5, pitch: 0.16 });
    return b.build();
  },
};
