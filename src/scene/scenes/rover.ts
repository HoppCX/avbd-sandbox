// A four-wheel rover on rough ground, with a ramp and loose crates. The vehicle itself is in rover-vehicle.ts.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import { floor, paint, paints } from './common.ts';
import { drivenRover } from './rover-vehicle.ts';

export const rover: SceneDef = {
  id: 'rover',
  title: 'Rover',
  category: 'machines',
  caption: 'Four motorised wheels on sprung sliding knuckles, driven over bumps, a ramp and loose crates.',
  hint: 'W and S drive, A and D steer. The wheels turn at different speeds to steer, like a tracked vehicle.',
  keys: ['w', 'a', 's', 'd'],
  build() {
    const b = new SceneBuilder();
    const rng = createRng(41);
    floor(b, [0.77, 0.66, 0.5], 0.9);
    const body = paint(b, 'vermilion', { roughness: 0.4, metalness: 0.2 });
    const trim = paint(b, 'bone', { roughness: 0.5 });
    const tyre = paint(b, 'charcoal', { roughness: 0.95 });
    const hub = paint(b, 'ochre', { roughness: 0.4, metalness: 0.6 });
    const rocks = paints(b, ['sienna', 'umber', 'ochre'], { roughness: 0.95, pattern: 3 });
    const crate = paints(b, ['verdigris', 'prussian', 'bone'], { roughness: 0.7, pattern: 1 });

    const chassis = drivenRover(b, { at: [0, 0, 0], materials: { body, trim, tyre, hub } }).chassis;

    // Terrain: a field of low bumps, a ramp with a drop, and a stack to drive through.
    for (let i = 0; i < 90; i++) {
      const x = rng.range(-6, 6);
      const z = rng.range(-9, -2.2);
      const h = rng.range(0.02, 0.11);
      b.box([rng.range(0.15, 0.5), h, rng.range(0.15, 0.5)], {
        at: [x, h - 0.01, z],
        rot: quat.fromAxisAngle([0, 1, 0], rng.range(0, Math.PI)),
        motion: 'static',
        friction: 0.9,
        material: rng.pick(rocks),
      });
    }
    const slope = 0.22;
    b.box([1.3, 0.08, 1.8], {
      at: [3.8, Math.sin(slope) * 1.8 - 0.04, 0.5],
      rot: quat.fromAxisAngle([1, 0, 0], slope),
      motion: 'static',
      friction: 1,
      material: rocks[0]!,
    });
    for (let row = 0; row < 4; row++) {
      for (let i = 0; i < 5 - row; i++) {
        b.box([0.2, 0.2, 0.2], {
          at: [-3.6 + (i + row * 0.5) * 0.42, 0.2 + row * 0.401, 0.2],
          density: 150,
          material: crate[(row + i) % crate.length]!,
        });
      }
    }

    b.follow(chassis);
    b.camera({ target: [0, 0.4, -2], distance: 11, yaw: 0.45, pitch: 0.55 });
    return b.build();
  },
};
