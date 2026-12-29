// A kinematic drum turning about a horizontal axis, tumbling a few hundred mixed bodies.

import { SceneBuilder, type Part } from '../builder.ts';
import type { SceneDef, SceneOption, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { placedHull } from '../../math/hull.ts';
import { countOption, floor, paint, paints, present, read } from './common.ts';

const COUNT = countOption('count', 'Bodies', 50, 4000, 320);
const SPEED: SceneOption = { id: 'speed', label: 'Turns per minute', min: -30, max: 30, step: 1, value: 7, live: true };

const RADIUS = 2.2;
const SIDES = 24;
const DEPTH = 0.85;
const CENTRE = 2.75;

export const drum: SceneDef = {
  id: 'drum',
  title: 'Tumbling drum',
  category: 'machines',
  caption: 'A turning drum with four paddles keeps a few hundred boxes, balls, barrels, gems and rocks in constant motion.',
  hint: 'Turn it faster until the load sticks to the wall. That takes about 20 turns per minute.',
  options: [COUNT, SPEED],
  build(options) {
    const count = read(options, COUNT);
    const turning = (turns: number): Vec3 => [0, 0, (turns * 2 * Math.PI) / 60];
    const first = read(options, SPEED);
    const b = new SceneBuilder();
    const rng = createRng(51);
    floor(b);
    const shell = paint(b, 'slate', { roughness: 0.5, metalness: 0.4 });
    const back = paint(b, [0.29, 0.31, 0.35], { roughness: 0.85 });
    const frame = paint(b, 'umber', { roughness: 0.8, pattern: 1 });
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
    // A back plate and a front pane to look through. Neither is drawn: seen from the side, the corners of a square plate would stick out.
    for (const side of [-1, 1]) {
      parts.push({
        shape: { type: 'box', half: [RADIUS, RADIUS, 0.05] },
        pos: [0, 0, side * (DEPTH + 0.05)],
        visible: false,
      });
    }
    const tub = b.compound(parts, { at: [0, CENTRE, 0], motion: 'kinematic', spin: turning(first), friction: 0.7 });
    const facing = quat.fromAxisAngle([1, 0, 0], Math.PI / 2);
    b.visual(tub, { type: 'cylinder', radius: RADIUS + wall * 0.7, halfLength: 0.05 }, { pos: [0, 0, -DEPTH - 0.05], rot: facing, material: back });
    // Spokes and a hub on the back, to see it turn when it is empty.
    for (const a of [0, Math.PI / 2]) {
      b.visual(tub, { type: 'box', half: [RADIUS, 0.07, 0.012] }, { pos: [0, 0, -DEPTH + 0.006], rot: quat.fromAxisAngle([0, 0, 1], a + Math.PI / 4), material: shell });
    }
    b.visual(tub, { type: 'cylinder', radius: 0.26, halfLength: 0.02 }, { pos: [0, 0, -DEPTH + 0.02], rot: facing, material: paddle });
    const motor = b.memory({ turns: first });
    b.script((rt) => {
      const wanted = present(rt, options, SPEED);
      if (wanted !== motor.turns) rt.setBodyVelocity(tub, [0, 0, 0], turning(wanted));
      motor.turns = wanted;
    });

    // Fill from the bottom of the drum upward, staying clear of the paddles.
    const limit = RADIUS - 0.56;
    const cell = Math.min(0.3, Math.cbrt(9 / count));
    const columns = Math.floor((2 * limit) / cell);
    const layers = Math.floor((2 * DEPTH - 0.06) / cell);
    const cut = (points: Vec3[]): Part['shape'] => placedHull(points.map((p) => v3.scale(p, cell * 0.44))).shape;
    const around = (sides: number, radius: number, y: number, turn = 0): Vec3[] =>
      Array.from({ length: sides }, (_, i) => { const a = ((i + turn) * 2 * Math.PI) / sides; return [radius * Math.cos(a), y, radius * Math.sin(a)]; });
    const gem = cut([...around(6, 0.6, 0.62, 0.5), ...around(6, 1, 0.2), [0, -0.85, 0]]);
    // Points all over a sphere that has been pressed flat a little, each kind of rock in its own way.
    const rocks = Array.from({ length: 5 }, () => {
      const flat: Vec3 = [1, rng.range(0.65, 0.85), rng.range(0.75, 1)];
      return cut(Array.from({ length: 14 }, (_, i): Vec3 => {
        const y = 1 - (2 * i + 1) / 14, level = Math.sqrt(1 - y * y), a = 2.4 * i + rng.range(-0.3, 0.3), far = rng.range(0.85, 1);
        return [flat[0] * far * level * Math.cos(a), flat[1] * far * y, flat[2] * far * level * Math.sin(a)];
      }));
    });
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
          const kind = rng.int(6);
          if (kind === 0) b.box([size * 0.95, size * 0.8, size * 0.8], options);
          else if (kind === 1) b.sphere(size, options);
          else if (kind === 2) b.capsule(size * 0.6, size * 0.4, options);
          else if (kind === 3) b.cylinder(size * 0.75, size * 0.65, options);
          else b.compound([{ shape: kind === 4 ? gem : rng.pick(rocks) }], options);
          placed++;
        }
      }
    }

    // The stand is scenery.
    const anchor = b.anchorBody();
    const behind = -DEPTH - 0.42;
    for (const side of [-1, 1]) {
      const foot: Vec3 = [side * 1.35, 0.08, behind], top: Vec3 = [0, CENTRE + 0.1, behind];
      b.visual(anchor, { type: 'box', half: [0.11, v3.distance(foot, top) / 2, 0.11] }, {
        pos: v3.lerp(foot, top, 0.5), rot: quat.fromTo([0, 1, 0], v3.normalize(v3.sub(top, foot))), material: frame,
      });
    }
    b.visual(anchor, { type: 'box', half: [2, 0.09, 0.2] }, { pos: [0, 0.09, behind], material: frame });
    b.visual(anchor, { type: 'cylinder', radius: 0.14, halfLength: 0.2 }, { pos: [0, CENTRE, behind + 0.12], rot: facing, material: paddle });

    b.headroom(512);
    b.camera({ target: [0, CENTRE - 0.2, 0], distance: 8.9, yaw: 0.3, pitch: 0.1 });
    return b.build();
  },
};
