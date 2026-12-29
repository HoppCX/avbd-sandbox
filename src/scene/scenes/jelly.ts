// Soft cubes and balls of tetrahedra, stacked with rigid crates.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import { floor, integerOption, paint, paints, read } from './common.ts';

const SOFTNESS = integerOption('stiffness', 'Stiffness (kPa)', 5, 300, 45);
const CELLS = 4;
const SIZE = 0.9;
const SKIN = 0.02;

export const jelly: SceneDef = {
  id: 'jelly',
  title: 'Jelly and crates',
  category: 'soft',
  caption: 'Neo-Hookean jelly blocks and wooden crates stacked on each other, solved together with the rest of the scene.',
  hint: 'Drag a corner of a jelly block. At this softness the taller towers buckle under their own weight; stiffen the jelly and they stand.',
  options: [SOFTNESS],
  build(options) {
    const mu = read(options, SOFTNESS) * 1000;
    const b = new SceneBuilder();
    floor(b);
    const jellies = paints(b, ['rose', 'verdigris', 'ochre', 'plum', 'vermilion'], { roughness: 0.18 });
    const wood = paint(b, 'sienna', { roughness: 0.75, pattern: 1 });
    const soft = { density: 250, mu, lambda: 6 * mu, damping: 0.02, radius: SKIN, solid: true, friction: 0.7 };
    const height = SIZE + 2 * SKIN;
    const crate = 0.36;

    let next = 0;
    const tower = (x: number, z: number, blocks: number, turn: number): void => {
      let y = 0.002;
      for (let i = 0; i < blocks; i++) {
        b.softBox({
          ...soft,
          center: [x, y + height / 2, z],
          rot: quat.fromAxisAngle([0, 1, 0], turn + i * 0.2),
          size: [SIZE, SIZE, SIZE],
          cells: [CELLS, CELLS, CELLS],
          material: jellies[next++ % jellies.length]!,
        });
        y += height + 0.002;
        b.box([crate, crate, crate], {
          at: [x, y + crate, z],
          rot: quat.fromAxisAngle([0, 1, 0], turn + i * 0.2 + 0.4),
          density: 200,
          material: wood,
        });
        y += 2 * crate + 0.002;
      }
    };
    tower(-1.7, 0, 2, 0);
    tower(0, -0.6, 3, 0.5);
    tower(1.7, 0.1, 1, -0.3);

    const blobs: Vec3[] = [[1.7, 3.6, 0.1], [-1.5, 5, 0.1]];
    for (const at of blobs) b.softBlob({ ...soft, center: at, sphere: 0.55, cells: CELLS, material: jellies[next++ % jellies.length]! });

    b.params({ iterations: 10, substeps: 2 });
    b.headroom(512);
    b.camera({ target: [0, 2.2, 0], distance: 11.5, yaw: 0.45, pitch: 0.2 });
    return b.build();
  },
};
