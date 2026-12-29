// Dominoes laid along an Archimedean spiral, and a ball to start them.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneRuntime, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { PIGMENT, countOption, floor, onAction, paint, read, rollingSpin } from './common.ts';

const COUNT = countOption('count', 'Dominoes', 60, 3000, 420);

const THICK = 0.05;
const TALL = 0.4;
const WIDE = 0.2;
const SPACING = 0.19;
const START = 1.3;
const TURN = 0.75;
const BALL = 0.12;

export const domino: SceneDef = {
  id: 'domino',
  title: 'Domino spiral',
  category: 'showpieces',
  caption: 'Dominoes on a spiral, set off from the outer end by a rolling ball.',
  hint: 'Take one domino out before the wave arrives, or knock one over in the middle and let two waves meet. Space pushes the ball again.',
  keys: [' '],
  options: [COUNT],
  build(options) {
    const count = read(options, COUNT);
    const b = new SceneBuilder();
    floor(b, [0.84, 0.79, 0.72], 0.8);
    // From where they start, outside, to the heart. The dark end is where they stand longest, and closest together.
    const sweep = [PIGMENT.vermilion, PIGMENT.ochre, PIGMENT.sage, PIGMENT.verdigris, PIGMENT.teal, PIGMENT.prussian, PIGMENT.plum, PIGMENT.rose];
    const bands = 48;
    const mats = Array.from({ length: bands }, (_, i) => {
      const t = (i / bands) * (sweep.length - 1);
      const k = Math.floor(t);
      return paint(b, v3.lerp([...sweep[k]!], [...sweep[k + 1]!], t - k), { roughness: 0.4 });
    });

    // Walk the spiral r = START + TURN theta / 2 pi in equal arc steps, from the outside in.
    const growth = TURN / (2 * Math.PI);
    const angles: number[] = [];
    let theta = 0;
    for (let i = 0; i < count; i++) {
      angles.push(theta);
      theta += SPACING / Math.hypot(START + growth * theta, growth);
    }
    angles.reverse();
    const at = (a: number, y: number): Vec3 => [(START + growth * a) * Math.cos(a), y, (START + growth * a) * Math.sin(a)];
    /** Unit direction of travel: toward decreasing angle. */
    const heading = (a: number): Vec3 => {
      const r = START + growth * a;
      return v3.normalize([-(growth * Math.cos(a) - r * Math.sin(a)), 0, -(growth * Math.sin(a) + r * Math.cos(a))]);
    };

    angles.forEach((a, i) => {
      const t = heading(a);
      b.box([THICK / 2, TALL / 2, WIDE / 2], {
        at: at(a, TALL / 2 + 0.0003),
        rot: quat.fromAxisAngle([0, 1, 0], Math.atan2(-t[2], t[0])),
        density: 700,
        friction: 0.6,
        material: mats[Math.floor((i / count) * bands)]!,
      });
    });

    const first = angles[0]!;
    const direction = heading(first);
    const ball = b.sphere(BALL, {
      at: v3.addScaled(at(first, BALL + 0.001), direction, -0.55),
      density: 1500,
      material: paint(b, 'chalk', { roughness: 0.2 }),
    });
    const velocity = v3.scale(direction, 2.2);
    const push = (rt: SceneRuntime): void => rt.setBodyVelocity(ball, velocity, rollingSpin(velocity, BALL));
    const manual = onAction(push);
    b.script((rt) => {
      if (rt.tick === 60) push(rt);
      manual(rt);
    });

    const outer = START + growth * first;
    b.params({ iterations: 8 });
    b.headroom(512);
    b.camera({ target: [0, 0, 0], distance: 3 + outer * 2.3, yaw: 0.3, pitch: 0.8 });
    return b.build();
  },
};
