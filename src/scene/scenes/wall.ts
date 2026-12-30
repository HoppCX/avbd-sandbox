// Fig. 13: a brick wall held together by breakable welds, hit by three balls.
//
// The bricks keep colliding while jointed (`collide`), so that a broken weld leaves two solid bricks behind.

import { SceneBuilder, type JointOptions } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import { floor, integerOption, paint, read } from './common.ts';

const WIDTH = integerOption('width', 'Bricks across', 8, 60, 40);
const HEIGHT = integerOption('height', 'Courses', 4, 30, 20);
const STRENGTH = { id: 'strength', label: 'Weld strength (kN)', min: 5, max: 120, step: 1, value: 40 };

const LENGTH = 0.4;
const COURSE = 0.2;
const DEPTH = 0.2;

export const wall: SceneDef = {
  id: 'wall',
  title: 'Breakable wall',
  category: 'fracture',
  figure: 'Fig. 13',
  caption: 'Every brick is welded to its neighbours by hard joints that snap above a set force. Three heavy stone balls knock holes in it, and the rest of the wall stays attached.',
  hint: 'Lower the weld strength and the whole wall comes down; raise it until it shrugs the balls off.',
  options: [WIDTH, HEIGHT, STRENGTH],
  build(options) {
    const width = read(options, WIDTH);
    const height = read(options, HEIGHT);
    const force = read(options, STRENGTH) * 1000;
    const b = new SceneBuilder();
    const rng = createRng(13);
    floor(b);
    // Bricks of one firing. Tones further apart look like camouflage: the eye then finds patches instead of bricks and holes.
    const fired: readonly Vec3[] = [[0.68, 0.34, 0.22], [0.62, 0.29, 0.19], [0.73, 0.41, 0.28], [0.55, 0.25, 0.18], [0.65, 0.31, 0.24]];
    const mats = fired.map((tone) => paint(b, tone, { roughness: 0.85, pattern: 2 }));
    // The paper breaks a joint on its force alone.
    const mortar: JointOptions = { breakForce: force, collide: true };

    const pitch = LENGTH + 0.001;
    const left = (-width * pitch) / 2;
    interface Brick { id: number; lo: number; hi: number }
    let below: Brick[] = [];
    for (let course = 0; course < height; course++) {
      // Running bond: odd courses start and end with a half brick.
      const edges = [0];
      for (let x = course % 2 === 0 ? 1 : 0.5; x < width; x += 1) edges.push(x);
      edges.push(width);
      const y = COURSE / 2 + course * COURSE;
      const row: Brick[] = [];
      for (let i = 0; i + 1 < edges.length; i++) {
        const lo = left + edges[i]! * pitch;
        const hi = left + edges[i + 1]! * pitch;
        const id = b.box([(hi - lo) / 2 - 0.0005, COURSE / 2, DEPTH / 2], {
          at: [(lo + hi) / 2, y, 0],
          material: rng.pick(mats),
          density: 1800,
          friction: 0.8,
        });
        if (i > 0) b.weld(row[i - 1]!.id, id, [lo, y, 0], mortar);
        if (course === 0) b.weld(b.anchorBody(), id, [(lo + hi) / 2, 0, 0], { ...mortar, breakForce: 4 * force });
        if (i === 0) b.weld(b.anchorBody(), id, [lo, y, 0], mortar);
        if (i + 2 === edges.length) b.weld(b.anchorBody(), id, [hi, y, 0], mortar);
        for (const under of below) {
          const from = Math.max(lo, under.lo);
          const to = Math.min(hi, under.hi);
          if (to - from > 0.05) b.weld(under.id, id, [(from + to) / 2, course * COURSE, 0], mortar);
        }
        row.push({ id, lo, hi });
      }
      below = row;
    }

    const span = width * pitch;
    const tall = height * COURSE;
    const stone = paint(b, 'slate', { roughness: 0.9, pattern: 3 });
    for (const side of [-1, 1]) {
      b.box([0.2, tall / 2 + 0.06, 0.24], { at: [side * (span / 2 + 0.202), tall / 2 + 0.06, 0], motion: 'static', material: stone, friction: 0.8 });
    }
    const ball = paint(b, 'bone', { roughness: 0.3 });
    for (const [across, up, delay] of [[-0.27, 0.35, 0], [0.04, 0.62, 2.2], [0.3, 0.45, 1.1]] as const) {
      b.sphere(0.55, { at: [across * span, Math.max(0.6, up * tall), 8 + 1.4 * delay], vel: [0, 1.5, -30], density: 1720, material: ball });
    }

    b.params({ iterations: 20 });
    b.headroom(512);
    b.camera({ target: [0, tall * 0.42, 0], distance: 4 + span * 0.92, yaw: 0.65, pitch: 0.2 });
    return b.build();
  },
};
