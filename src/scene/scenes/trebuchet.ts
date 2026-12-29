// A counterweight trebuchet with a hinge release.
//
// The arm is hinged on a frame with a hinged counterweight on its short end. A kinematic block holds the counterweight up
// until it is drawn aside. The stone rides in a cup beside the tip on a ball joint that breaks above a set force. The
// force on that joint climbs steadily through the throw, so the breaking force picks the release angle, and with it the
// range. The three settings are forces measured to bring the stone down on the three stacks.
import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneOption, SceneRuntime, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { floor, onAction, paint, paints, read } from './common.ts';

const RELEASE: SceneOption = { id: 'release', label: 'Release joint: weak to strong', min: 1, max: 3, step: 1, value: 2 };
/** Breaking force in N for each setting, and where that stone's stack stands. */
const THROWS = [[330, 7.1], [380, 10.8], [430, 13.7]] as const;

const PIVOT = 3;
const LONG = 3.4;
const SHORT = 1.1;
/** Depth of the counterweight's centre below its hinge. */
const HANG = 0.55;
const COUNTERWEIGHT = 200;
const STONE = 0.2;
const STONE_MASS = 6;

export const trebuchet: SceneDef = {
  id: 'trebuchet',
  title: 'Trebuchet',
  category: 'machines',
  caption: 'A hinged counterweight swings the arm. The joint holding the stone breaks on the way over, and the stone flies on.',
  hint: 'The arm is loosed after a second and a half, or with Space. A stronger release joint lets go later and throws to the next stack.',
  keys: [' '],
  options: [RELEASE],
  build(options) {
    const release = THROWS[read(options, RELEASE) - 1]![0];
    const b = new SceneBuilder();
    floor(b, [0.68, 0.7, 0.55], 0.6);
    const timber = paints(b, ['umber', 'sienna'], { roughness: 0.85, pattern: 1 });
    const iron = paint(b, 'iron', { roughness: 0.45, metalness: 0.7 });
    const stone = paint(b, 'vermilion', { roughness: 0.6, pattern: 5 });
    const rim = paint(b, 'bone', { roughness: 0.7 });
    const crates = paints(b, ['teal', 'ochre', 'prussian', 'verdigris'], { roughness: 0.7, pattern: 1 });

    for (const side of [-1, 1]) {
      const z = side * 0.62;
      b.box([0.1, PIVOT / 2, 0.08], { at: [0, PIVOT / 2, z], motion: 'static', material: timber[0]! });
      b.box([1.6, 0.06, 0.08], { at: [0, 0.06, side * 0.82], motion: 'static', material: timber[1]! });
      for (const end of [-1, 1]) {
        const foot: Vec3 = [end * 1.4, 0.1, side * 0.74], head: Vec3 = [end * 0.06, PIVOT * 0.72, side * 0.66];
        b.visual(b.anchorBody(), { type: 'box', half: [0.055, v3.distance(foot, head) / 2, 0.045] }, {
          pos: v3.lerp(foot, head, 0.5), rot: quat.fromTo([0, 1, 0], v3.normalize(v3.sub(head, foot))), material: timber[1]!,
        });
      }
      b.visual(b.anchorBody(), { type: 'cylinder', radius: 0.09, halfLength: 0.12 }, {
        pos: [0, PIVOT, z], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: iron,
      });
    }

    // Cocked: the long end points back and down, the short end forward and up.
    const cock = Math.asin((PIVOT - 0.32) / LONG);
    const along: Vec3 = [-Math.cos(cock), -Math.sin(cock), 0];
    const onArm = (s: number): Vec3 => [along[0] * s, PIVOT + along[1] * s, 0];
    const tip = onArm(LONG);
    const elbow = onArm(-SHORT);

    const half = (LONG + SHORT) / 2;
    const arm = b.box([half, 0.075, 0.075], {
      at: onArm((LONG - SHORT) / 2), rot: quat.fromAxisAngle([0, 0, 1], cock), mass: 25, material: timber[1]!,
    });
    b.hinge(b.anchorBody(), arm, [0, PIVOT, 0], [0, 0, 1]);

    const weight = b.compound(
      [-1, 1].map((side) => ({ shape: { type: 'box' as const, half: [0.32, 0.3, 0.14] as Vec3 }, pos: [0, 0, side * 0.25] as Vec3 })),
      { at: [elbow[0], elbow[1] - HANG, 0], mass: COUNTERWEIGHT, material: iron },
    );
    for (const side of [-1, 1]) {
      b.visual(weight, { type: 'box', half: [0.05, HANG / 2, 0.025] }, { pos: [0, HANG / 2, side * 0.12], material: iron });
    }
    b.hinge(arm, weight, elbow, [0, 0, 1]);

    // The stone sits in a cup beside the tip, clear of the arm, so that once released nothing strikes it again.
    const beside = 0.3;
    const ball = b.sphere(STONE, { at: [tip[0], tip[1], beside], mass: STONE_MASS, friction: 0.6, material: stone });
    b.ball(arm, ball, [tip[0], tip[1], beside], { breakForce: release });
    b.visual(arm, { type: 'torus', radius: 0.15, tube: 0.022 }, { pos: [-half, -0.1, beside], material: rim });
    b.visual(arm, { type: 'box', half: [0.04, 0.02, 0.1] }, { pos: [-half, -0.1, 0.13], material: rim });

    // The counterweight stands on a prop that is later knocked away. It starts sunk by the contact slop, so that the prop
    // takes the load from the first step and the arm does not move (and jolt the stone joint) before it is loosed.
    const underside = elbow[1] - HANG - 0.3;
    const prop = b.box([0.09, (underside + 0.002) / 2, 0.42], {
      at: [elbow[0], (underside + 0.002) / 2, 0], motion: 'kinematic', friction: 0, material: timber[0]!,
    });

    for (const [stack, [, x]] of THROWS.entries()) {
      for (let level = 0; level < 7; level++) {
        for (let k = 0; k < 2; k++) {
          b.box([0.25, 0.25, 0.25], {
            at: [x, 0.2502 + level * 0.5004, k * 0.52],
            density: 30,
            friction: 0.6,
            material: crates[(level + k + stack) % crates.length]!,
          });
        }
      }
    }

    const stop = b.memory({ loosed: -1 });
    const loose = (rt: SceneRuntime): void => {
      if (stop.loosed >= 0) return;
      stop.loosed = rt.tick;
      rt.setBodyVelocity(prop, [6, 0, 0]);
    };
    const manual = onAction(loose);
    b.script((rt) => {
      if (rt.tick === 90) loose(rt);
      manual(rt);
      // Once it is clear of the weight, the block drops into the ground, out of sight.
      if (stop.loosed >= 0 && rt.tick === stop.loosed + 10) rt.setBodyVelocity(prop, [0, -6, 0]);
      if (stop.loosed >= 0 && rt.tick === stop.loosed + 60) rt.setBodyVelocity(prop, [0, 0, 0]);
    });

    b.params({ substeps: 4, iterations: 10 });
    // From behind the machine and to one side, so that the whole range fits the picture, and the ten metres that the stone rises.
    b.camera({ target: [5.5, 4.3, 0], distance: 22, yaw: -0.65, pitch: 0.24 });
    return b.build();
  },
};
