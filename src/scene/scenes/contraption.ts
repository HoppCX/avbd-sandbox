// A chain reaction. One push on a marble sets off eight stages, by weight, contact and joints alone.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneRuntime, Vec3 } from '../types.ts';
import { FRONT, PLINTH, bellCrank, bigWheel, dominoes, jellyGate, lift, marbleRun, palette, tower, trampoline, trebuchet } from './contraption-stages.ts';
import { countOption, floor, onAction, read } from './common.ts';

const BALLS = countOption('count', 'Balls in the tower', 60, 3000, 400);

/** The tick of the push. */
const PUSH = 90;

export const contraption: SceneDef = {
  id: 'contraption',
  title: 'Chain reaction',
  category: 'machines',
  caption: 'One push on a marble, and eight stages set each other off until a trebuchet brings down a crate of balls. On the way, chain links of 150 grams carry 120 kilograms of iron.',
  hint: 'The marble is pushed after a second and a half, or with Space. Take anything out of the machine and see where it stops.',
  keys: [' '],
  options: [BALLS],
  build(options) {
    const b = new SceneBuilder();
    floor(b, [0.82, 0.78, 0.71]);
    const p = palette(b);
    b.box([7.75, PLINTH / 2, 1.75], { at: [0.4, PLINTH / 2, -0.35], motion: 'static', friction: 0.6, material: p.plinth });

    const { marble } = marbleRun(b, p);
    const { crank } = bellCrank(b, p);
    dominoes(b, p);
    const { iron, passenger } = lift(b, p);
    trampoline(b, p);
    bigWheel(b, p);
    const { gate } = jellyGate(b, p);
    const { stone } = trebuchet(b, p);
    const { post, balls } = tower(b, p, read(options, BALLS));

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
    b.camera({ target: [-0.4, 3.3, 0], distance: 18, yaw: 0.3, pitch: 0.18 });
    b.shot({ cue: { body: marble, moved: 0.1 }, camera: { target: [-5.6, 4.5, 0], distance: 4.8, yaw: 0.25, pitch: 0.3 } });
    b.shot({ cue: { body: crank, moved: 0.05 }, camera: { target: [-2.6, 3.7, FRONT], distance: 6, yaw: -0.35, pitch: 0.2 } });
    b.shot({ cue: { body: iron, moved: 0.1 }, camera: { target: [0.5, 3.3, FRONT], distance: 8, yaw: 0.35, pitch: 0.12 } });
    b.shot({ cue: { body: passenger, moved: 2.2 }, camera: { target: [0.6, -0.1, 0], distance: 5, yaw: 0.2, pitch: 0.12 }, follow: passenger });
    b.shot({ cue: { body: gate, moved: 0.03 }, camera: { target: [7, 1.4, -0.2], distance: 5, yaw: 0.5, pitch: 0.16 } });
    b.shot({ cue: { body: stone, moved: 0.3 }, camera: { target: [-2, -0.9, 1], distance: 13, yaw: 0.1, pitch: 0.14 }, follow: stone });
    b.shot({ cue: { body: post, moved: 0.1 }, camera: { target: [-2.2, 3.5, -0.6], distance: 8, yaw: 0.35, pitch: 0.2 } });
    b.shot({ cue: { body: balls[0]!, moved: 3.5 }, camera: { target: [-1, 2.4, 0], distance: 13.5, yaw: 0.2, pitch: 0.26 } });
    return b.build();
  },
};
