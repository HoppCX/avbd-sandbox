// A hopper full of mixed blocks that drains through its throat into a tray.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { countOption, floor, paint, paints, read } from './common.ts';

const COUNT = countOption('count', 'Blocks', 500, 60_000, 3000, 8000);

const THROAT = 0.55;
const MOUTH = 2.6;
const BOTTOM = 1.6;
const TOP = 3.8;
const PLATE = 0.1;
/** Each face narrows toward the throat in this many slats. */
const SLATS = 10;

export const avalanche: SceneDef = {
  id: 'avalanche',
  title: 'Hopper flow',
  category: 'scale',
  caption: 'Thousands of mixed blocks jam, arch and pour through the throat of a square hopper.',
  hint: 'Throw a ball into the hopper to break an arch over the throat.',
  options: [COUNT],
  build(options) {
    const count = read(options, COUNT);
    const b = new SceneBuilder();
    const rng = createRng(81);
    floor(b);
    const hopper = paint(b, 'slate', { roughness: 0.45, metalness: 0.5 });
    const tray = paint(b, 'umber', { roughness: 0.8, pattern: 1 });
    const mats = paints(b, ['bone', 'slate', 'chalk', 'copper', 'charcoal', 'vermilion'], { roughness: 0.5 });

    const slope = Math.atan2(TOP - BOTTOM, MOUTH - THROAT);
    const length = Math.hypot(TOP - BOTTOM, MOUTH - THROAT);
    const face = { motion: 'static', friction: 0.35, material: hopper } as const;
    // Full-width plates would cross each other and stick out as blades below the throat.
    for (let k = 0; k < SLATS; k++) {
      const t = (k + 0.5) / SLATS;
      const wide = THROAT + t * (MOUTH - THROAT);
      // Slat centres sit half a thickness outside the inner surface.
      const out = wide + (Math.sin(slope) * PLATE) / 2;
      const y = BOTTOM + t * (TOP - BOTTOM) - (Math.cos(slope) * PLATE) / 2;
      for (const side of [-1, 1]) {
        b.box([length / SLATS / 2, PLATE / 2, wide], { ...face, at: [side * out, y, 0], rot: quat.fromAxisAngle([0, 0, 1], side * slope) });
        b.box([wide, PLATE / 2, length / SLATS / 2], { ...face, at: [0, y, side * out], rot: quat.fromAxisAngle([1, 0, 0], -side * slope) });
      }
    }
    // Posts up the four corners close the notches between the slats of neighbouring faces.
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const low: Vec3 = [sx * THROAT, BOTTOM, sz * THROAT];
        const high: Vec3 = [sx * MOUTH, TOP, sz * MOUTH];
        const along = v3.sub(high, low);
        b.capsule(0.14, v3.length(along) / 2, { ...face, at: v3.lerp(low, high, 0.5), rot: quat.fromTo([0, 1, 0], v3.normalize(along)) });
      }
    }
    // A frame to stand in: a rim that hides the upper ends of the slats, and four legs outside the tray's reach of the throat.
    const timber = paint(b, 'umber', { roughness: 0.8, pattern: 1 });
    const outer = MOUTH + 0.17;
    for (const side of [-1, 1]) {
      b.box([0.1, 0.13, outer + 0.1], { ...face, material: timber, at: [side * outer, TOP, 0] });
      b.box([outer - 0.1, 0.13, 0.1], { ...face, material: timber, at: [0, TOP, side * outer] });
      for (const other of [-1, 1]) b.box([0.13, TOP / 2 - 0.06, 0.13], { ...face, material: timber, at: [side * outer, TOP / 2 - 0.07, other * outer] });
    }
    for (const side of [-1, 1]) {
      b.box([0.1, 0.25, 3.2], { at: [side * 3.3, 0.25, 0], motion: 'static', material: tray });
      b.box([3.2, 0.25, 0.1], { at: [0, 0.25, side * 3.3], motion: 'static', material: tray });
    }

    const cell = 0.24;
    const perSide = Math.min(20, Math.max(10, Math.round(Math.cbrt(count) * 1.1)));
    for (let n = 0; n < count; n++) {
      const half: Vec3 = [rng.range(0.06, 0.11), rng.range(0.06, 0.11), rng.range(0.06, 0.11)];
      b.box(half, {
        at: [
          ((n % perSide) - (perSide - 1) / 2) * cell,
          TOP + 0.3 + Math.floor(n / (perSide * perSide)) * cell,
          ((Math.floor(n / perSide) % perSide) - (perSide - 1) / 2) * cell,
        ],
        density: 800,
        friction: 0.45,
        material: rng.pick(mats),
      });
    }

    // Small light blocks at speed turn a lot within one step. Two short ones let a tenth as many sink deep into each other as one long one does.
    b.params({ substeps: 2, iterations: 5 });
    b.headroom(512);
    b.camera({ target: [0, 2.2, 0], distance: 14, yaw: 0.6, pitch: 0.34 });
    return b.build();
  },
};
