// A rover on a course: ramps, walls of crates and a slalom. The vehicle itself is in rover-vehicle.ts.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { floor, paint, paints } from './common.ts';
import { drivenRover } from './rover-vehicle.ts';

export const rover: SceneDef = {
  id: 'rover',
  title: 'Rover',
  category: 'machines',
  caption: 'Four motorised wheels on sprung, sliding knuckles. The rover shows the course by itself until you take the wheel.',
  hint: 'W and S drive, A and D steer. There are two ramps, three walls of crates and a slalom.',
  keys: ['w', 'a', 's', 'd'],
  build() {
    const b = new SceneBuilder();
    floor(b, [0.77, 0.66, 0.5], 0.9);
    const body = paint(b, 'vermilion', { roughness: 0.4, metalness: 0.2 });
    const trim = paint(b, 'bone', { roughness: 0.5 });
    const tyre = paint(b, 'charcoal', { roughness: 0.95 });
    const hub = paint(b, 'ochre', { roughness: 0.4, metalness: 0.6 });
    const logs = paints(b, ['umber', 'sienna'], { roughness: 0.9, pattern: 1 });
    const wood = paints(b, ['ochre', [0.74, 0.52, 0.24], [0.78, 0.57, 0.3]], { roughness: 0.8, pattern: 1 });
    const rail = paint(b, 'umber', { roughness: 0.8, pattern: 1 });
    const crate = paints(b, ['verdigris', 'prussian', 'ochre'], { roughness: 0.7, pattern: 1 });

    /** Until somebody takes the wheel, the rover shows the course by itself: over the logs, up the ramp and into the crates. */
    const tour = b.memory({ over: false });
    const { chassis } = drivenRover(b, {
      at: [0, 0, 0], materials: { body, trim, tyre, hub },
      driver: ({ input: { x, y }, time }) => {
        tour.over ||= x !== 0 || y !== 0;
        return tour.over ? { x, y } : { x: 0, y: time > 0.7 && time < 6.2 ? 0.85 : 0 };
      },
    });

    // Half-buried logs, those for the left wheels between those for the right ones, so that the rover rolls from side to side.
    const across = quat.fromAxisAngle([0, 0, 1], Math.PI / 2);
    for (let i = 0; i < 6; i++) {
      for (const side of [-1, 1]) {
        b.capsule(0.16, 0.55, {
          at: [side * 0.78, -0.16 + 0.05 + 0.012 * i, -2.6 - i * 0.95 - (side > 0 ? 0.47 : 0)], rot: across, motion: 'static', friction: 0.9, material: logs[i % logs.length]!,
        });
      }
    }

    /** A ramp of planks between two walls that rises towards -Z, with its foot at `foot`. */
    const ramp = (foot: Vec3, length: number, slope: number, turn: number): void => {
      const rot = quat.mul(quat.fromAxisAngle([0, 1, 0], turn), quat.fromAxisAngle([1, 0, 0], slope));
      const planks = Math.round(length / 0.3);
      const place = (p: Vec3): Vec3 => v3.add(foot, quat.rotate(rot, p));
      for (let i = 0; i < planks; i++) {
        b.box([1.25, 0.04, 0.145], { at: place([0, -0.02, -(i + 0.5) * 0.3]), rot, motion: 'static', friction: 1, material: wood[i % wood.length]! });
      }
      const top = planks * 0.3;
      for (const side of [-1, 1]) {
        b.box([0.05, 0.11, top / 2], { at: place([side * 1.3, 0.02, -top / 2]), rot, motion: 'static', friction: 0.4, material: rail });
        const post = place([side * 1.22, -0.1, -top + 0.12]);
        b.box([0.07, post[1] / 2, 0.07], { at: [post[0], post[1] / 2, post[2]], rot: quat.fromAxisAngle([0, 1, 0], turn), motion: 'static', material: rail });
      }
    };
    ramp([0, 0, -9.6], 3.6, 0.2, 0);
    ramp([-7, 0, 1], 5.1, 0.26, -0.9);

    /** Crates in a wall, as many in the lowest row as given. */
    const wall = (at: Vec3, rows: number, turn: number): void => {
      const rot = quat.fromAxisAngle([0, 1, 0], turn);
      for (let row = 0; row < rows; row++) {
        for (let i = 0; i < rows - row; i++) {
          b.box([0.2, 0.2, 0.2], {
            at: v3.add(at, quat.rotate(rot, [(i - (rows - row - 1) / 2) * 0.42, 0.2005 + row * 0.401, 0])), rot,
            density: 90, material: crate[(row + i) % crate.length]!,
          });
        }
      }
    };
    wall([0, 0, -16.2], 7, 0);
    wall([5.5, 0, -8], 5, -0.7);
    wall([-5, 0, -11], 4, 0.6);

    // Light bollards to steer around, or not.
    for (let i = 0; i < 7; i++) {
      b.box([0.09, 0.32, 0.09], { at: [4.2 + 1.1 * Math.sin(i * 1.5), 0.3205, 1.5 - i * 1.25], density: 60, material: i % 2 === 0 ? body : trim });
    }

    b.follow(chassis);
    b.camera({ target: [0, 0.6, -1.4], distance: 8.5, yaw: 0.5, pitch: 0.27 });
    return b.build();
  },
};
