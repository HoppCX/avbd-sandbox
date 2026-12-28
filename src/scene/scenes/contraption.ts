// A chain reaction. One push on a marble sets off seven stages, each by weight, contact and joints alone.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneRuntime, Vec3 } from '../types.ts';
import { PLINTH, bellCrank, bigWheel, dominoes, jellyGate, lift, marbleRun, palette, tower, trampoline, trebuchet } from './contraption-stages.ts';
import { countOption, floor, onAction, read } from './common.ts';

const BALLS = countOption('count', 'Balls in the tower', 60, 2000, 240);

/** The tick of the push. */
const PUSH = 90;

export const contraption: SceneDef = {
  id: 'contraption',
  title: 'Chain reaction',
  category: 'machines',
  caption: 'A marble topples a slab five hundred times its first domino\u2019s weight, iron lifts a ball, a jelly fires a trebuchet. Nothing is scripted after the first push.',
  hint: 'The marble is pushed after a second and a half, or with Space. Take anything out of the machine and see where it stops.',
  keys: [' '],
  options: [BALLS],
  build(options) {
    const b = new SceneBuilder();
    floor(b, [0.82, 0.78, 0.71]);
    const p = palette(b);
    b.box([7.75, PLINTH / 2, 1.75], { at: [0.4, PLINTH / 2, -0.35], motion: 'static', friction: 0.6, material: p.timber });

    const { marble } = marbleRun(b, p);
    bellCrank(b, p);
    dominoes(b, p);
    lift(b, p);
    trampoline(b, p);
    bigWheel(b, p);
    jellyGate(b, p);
    trebuchet(b, p);
    tower(b, p, read(options, BALLS));

    const velocity: Vec3 = [1.2, 0, 0];
    let pushed = false;
    const push = (rt: SceneRuntime): void => {
      if (!pushed) rt.setBodyVelocity(marble, velocity);
      pushed = true;
    };
    const manual = onAction(push);
    b.script((rt) => {
      if (rt.tick === 0) pushed = false;
      if (rt.tick === PUSH) push(rt);
      manual(rt);
    });

    b.params({ substeps: 4, iterations: 5 });
    b.camera({ target: [0.4, 2.6, 0], distance: 17, yaw: 0.35, pitch: 0.18 });
    return b.build();
  },
};
