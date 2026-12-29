// A kinematic drum turning about a horizontal axis, tumbling a few hundred mixed bodies.

import { SceneBuilder, type Part } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import { countOption, floor, paint, paints, read } from './common.ts';

const COUNT = countOption('count', 'Bodies', 50, 4000, 320);
const SPEED = { id: 'speed', label: 'Turns per minute', min: -30, max: 30, step: 1, value: 7 };

const RADIUS = 2.2;
const SIDES = 16;
const DEPTH = 0.85;
const CENTRE = 2.75;

export const drum: SceneDef = {
  id: 'drum',
  title: 'Tumbling drum',
  category: 'machines',
  caption: 'A turning drum with four paddles keeps a few hundred boxes, balls and capsules in constant motion.',
  hint: 'Change the turning speed, or raise the count until the drum is half full.',
  options: [COUNT, SPEED],
  build(options) {
    const count = read(options, COUNT);
    const speed = (read(options, SPEED) * 2 * Math.PI) / 60;
    const b = new SceneBuilder();
    const rng = createRng(51);
    floor(b);
    const shell = paint(b, 'slate', { roughness: 0.5, metalness: 0.4 });
    const back = paint(b, 'charcoal', { roughness: 0.8 });
    const paddle = paint(b, 'ochre', { roughness: 0.6 });
    const mats = paints(b, ['vermilion', 'blush', 'bone', 'verdigris', 'prussian', 'ochre', 'sage'], { roughness: 0.55, pattern: 5 });

    const wall = 0.12;
    const half = (RADIUS + wall) * Math.tan(Math.PI / SIDES);
    const parts: Part[] = [];
    for (let i = 0; i < SIDES; i++) {
      const a = (2 * Math.PI * i) / SIDES;
      parts.push({
        shape: { type: 'box', half: [half, wall / 2, DEPTH + 0.07] },
        pos: [(RADIUS + wall / 2) * Math.cos(a), (RADIUS + wall / 2) * Math.sin(a), 0],
        rot: quat.fromAxisAngle([0, 0, 1], a + Math.PI / 2),
        material: shell,
      });
    }
    for (let i = 0; i < 4; i++) {
      const a = (Math.PI / 2) * i;
      parts.push({
        shape: { type: 'box', half: [0.24, 0.045, DEPTH] },
        pos: [(RADIUS - 0.24) * Math.cos(a), (RADIUS - 0.24) * Math.sin(a), 0],
        rot: quat.fromAxisAngle([0, 0, 1], a),
        material: paddle,
      });
    }
    // Panes at the back and at the front keep the contents in. They are square and not drawn: what is seen of the back is a disc.
    for (const side of [-1, 1]) {
      parts.push({
        shape: { type: 'box', half: [RADIUS, RADIUS, 0.05] },
        pos: [0, 0, side * (DEPTH + 0.05)],
        visible: false,
      });
    }
    const body = b.compound(parts, { at: [0, CENTRE, 0], motion: 'kinematic', spin: [0, 0, speed], friction: 0.7 });
    b.visual(body, { type: 'cylinder', radius: RADIUS + wall / 2, halfLength: 0.05 }, {
      pos: [0, 0, -DEPTH - 0.05], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: back,
    });

    // Fill from the bottom of the drum upward, staying clear of the paddles.
    const limit = RADIUS - 0.56;
    const cell = Math.min(0.3, Math.cbrt(9 / count));
    const columns = Math.floor((2 * limit) / cell);
    const layers = Math.floor((2 * DEPTH - 0.06) / cell);
    let placed = 0;
    for (let row = 0; row < columns && placed < count; row++) {
      for (let i = 0; i < columns && placed < count; i++) {
        for (let k = 0; k < layers && placed < count; k++) {
          const x = (i - (columns - 1) / 2) * cell;
          const y = (row - (columns - 1) / 2) * cell;
          const z = (k - (layers - 1) / 2) * cell;
          if (Math.hypot(Math.abs(x) + cell / 2, Math.abs(y) + cell / 2) > limit) continue;
          const size = cell * 0.44;
          const options = { at: [x, CENTRE + y, z] as [number, number, number], density: 500, friction: 0.6, material: rng.pick(mats) };
          const kind = rng.int(3);
          if (kind === 0) b.box([size * 0.95, size * 0.8, size * 0.8], options);
          else if (kind === 1) b.sphere(size, options);
          else b.capsule(size * 0.6, size * 0.4, options);
          placed++;
        }
      }
    }

    // The stand is scenery.
    const anchor = b.anchorBody();
    for (const side of [-1, 1]) {
      b.visual(anchor, { type: 'box', half: [0.14, CENTRE / 2, 0.14] }, { pos: [side * 1.1, CENTRE / 2, -DEPTH - 0.3], material: back });
    }

    b.headroom(512);
    b.camera({ target: [0, CENTRE - 0.2, 0], distance: 8.8, yaw: 0.25, pitch: 0.08 });
    return b.build();
  },
};
