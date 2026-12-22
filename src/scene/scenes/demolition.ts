// A column-and-slab building and a wrecking ball on a crane.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import * as v3 from '../../math/vec.ts';
import { floor, integerOption, onAction, paint, paints, read } from './common.ts';

const FLOORS = integerOption('floors', 'Floors', 2, 12, 5);

const BAY = 1.5;
const COLUMN = 1;
const SLAB = 0.16;
const LINKS = 12;
const LINK = 0.4;
const BALL = 0.55;
const SWING = 1.15;

export const demolition: SceneDef = {
  id: 'demolition',
  title: 'Wrecking ball',
  category: 'structures',
  caption: 'A building of loose columns and floor slabs, and a three-tonne ball on a chain swinging into it.',
  hint: 'Press Space to haul the ball back for another swing.',
  keys: [' '],
  options: [FLOORS],
  build(options) {
    const floors = read(options, FLOORS);
    const b = new SceneBuilder();
    floor(b, [0.7, 0.67, 0.6]);
    const columns = paints(b, ['bone', 'chalk'], { roughness: 0.85, pattern: 3 });
    const slabs = paints(b, ['slate', 'verdigris', 'slate', 'sienna'], { roughness: 0.9, pattern: 3 });
    const steel = paint(b, 'ochre', { roughness: 0.45, metalness: 0.5 });
    const iron = paint(b, 'charcoal', { roughness: 0.4, metalness: 0.85 });

    const storey = COLUMN + SLAB + 0.0012;
    const height = floors * storey;
    // The ball hangs level with the middle of a low building, and no higher than the third floor of a tall one.
    const strike = Math.min(3.05, height / 2);
    const mast = strike + LINKS * LINK + BALL;
    for (let level = 0; level < floors; level++) {
      const base = level * storey;
      for (let i = -1; i <= 1; i++) {
        for (let k = -1; k <= 1; k++) {
          b.box([0.11, COLUMN / 2, 0.11], {
            at: [i * BAY, base + COLUMN / 2 + 0.0004, k * BAY],
            density: 1500,
            friction: 0.7,
            material: columns[level % columns.length]!,
          });
        }
      }
      for (const i of [-0.5, 0.5]) {
        for (const k of [-0.5, 0.5]) {
          b.box([BAY / 2 - 0.002, SLAB / 2, BAY / 2 - 0.002], {
            at: [i * BAY, base + COLUMN + SLAB / 2 + 0.0008, k * BAY],
            density: 1400,
            friction: 0.7,
            material: slabs[level % slabs.length]!,
          });
        }
      }
    }

    // The crane stands behind the plane of the swing, with its jib reaching forward to the pivot.
    const pivot: Vec3 = [-BAY - BALL - 0.55, mast, 0];
    const base = b.anchorBody();
    b.box([0.18, mast / 2 + 0.15, 0.18], { at: [pivot[0], mast / 2 + 0.15, -3.2], motion: 'static', material: steel });
    b.box([0.12, 0.1, 1.5], { at: [pivot[0], mast + 0.16, -1.52], motion: 'static', material: steel });
    b.box([0.6, 0.25, 0.6], { at: [pivot[0], 0.25, -3.9], motion: 'static', material: iron });

    const away: Vec3 = [-Math.sin(SWING), -Math.cos(SWING), 0];
    const points = Array.from({ length: LINKS + 1 }, (_, i) => v3.addScaled(pivot, away, i * LINK));
    const centre = v3.addScaled(points[LINKS]!, away, BALL);
    const ball = b.sphere(BALL, { at: centre, mass: 3000, material: iron, friction: 0.5 });
    b.chain(points, { radius: 0.05, linkMass: 12, material: iron, from: base, to: ball });

    b.script(onAction((rt) => rt.setBodyVelocity(ball, [-7.5, 2.5, 0], [0, 0, 0])));

    const tallest = Math.max(height, mast);
    b.camera({ target: [-1.2, tallest * 0.46, 0], distance: 7 + tallest * 1.25, yaw: 0.5, pitch: 0.2 });
    return b.build();
  },
};
