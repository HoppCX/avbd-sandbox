// Fig. 1: a thick circular wall of blocks, broken open by a heavy sphere.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import { countOption, floor, paint, paints, read, rollingSpin } from './common.ts';

const COUNT = countOption('count', 'Blocks', 2000, 110_000, 6000, 40_000);

export const pile: SceneDef = {
  id: 'pile',
  title: 'Ring wall',
  category: 'contact',
  figure: 'Fig. 1',
  caption: 'A thick circular wall of blocks held only by contact and friction, hit by a sphere weighing many tonnes. The paper runs this at 4 iterations per step.',
  hint: 'Raise the block count, then throw more weight at what is left standing.',
  options: [COUNT],
  build(options) {
    const target = read(options, COUNT);
    const b = new SceneBuilder();
    const rng = createRng(11);
    floor(b);
    const sand = paints(b, [[0.8, 0.765, 0.7], [0.74, 0.7, 0.63], [0.85, 0.82, 0.76], [0.67, 0.625, 0.555]], { roughness: 0.8, pattern: 2 });
    const glazed = paints(b, ['teal', 'prussian', [0.13, 0.27, 0.32]], { roughness: 0.4, pattern: 2 });

    // Proportions of the figure: the height grows with the radius, so the count fixes both.
    const rows = target < 12_000 ? 2 : target < 40_000 ? 3 : 5;
    const courses = Math.max(7, Math.round(1.25 * Math.sqrt(target / (18.75 * rows))));
    const around = Math.max(24, Math.round(target / (rows * courses)));
    const pitch = 0.42;
    const depth = 0.25;
    const height = 0.2;
    const inner = (around * pitch) / (2 * Math.PI);

    for (let row = 0; row < rows; row++) {
      const radius = inner + row * (depth + 0.003);
      // Half length that leaves the inner corners of neighbouring blocks 4 mm apart.
      const half = (radius - depth / 2) * Math.tan(Math.PI / around) - 0.002;
      for (let course = 0; course < courses; course++) {
        const y = height / 2 + course * (height + 0.0004);
        for (let i = 0; i < around; i++) {
          const angle = (2 * Math.PI * (i + 0.5 * (course % 2))) / around;
          b.box([half, height / 2, depth / 2], {
            at: [radius * Math.cos(angle), y, radius * Math.sin(angle)],
            rot: quat.fromAxisAngle([0, 1, 0], -(angle + Math.PI / 2)),
            // Every fifth course is glazed, so that one sees where the blocks of the rubble came from.
            material: rng.pick(course % 5 === 3 ? glazed : sand),
            friction: 0.7,
            density: 900,
          });
        }
      }
    }

    const outer = inner + rows * depth;
    const wall = courses * height;
    const radius = Math.min(3.5, Math.max(1.1, 0.42 * wall));
    const velocity = [0, 0, -14] as const;
    b.sphere(radius, {
      at: [0, radius + 0.01, outer + radius + 3],
      vel: [...velocity],
      spin: rollingSpin([...velocity], radius),
      density: 2000,
      friction: 0.6,
      material: paint(b, 'steel', { roughness: 0.2, metalness: 1 }),
    });

    b.params({ iterations: 4 });
    b.headroom(512);
    b.camera({ target: [0, wall * 0.3, outer * 0.55], distance: outer * 1.35 + 9, yaw: 0.55, pitch: 0.42 });
    return b.build();
  },
};
