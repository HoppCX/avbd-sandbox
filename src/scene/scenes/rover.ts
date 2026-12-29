// A four-wheel rover: motorised hinges for wheels, sliding knuckles on springs for suspension, skid steering.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';
import { floor, paint, paints } from './common.ts';

const WHEEL = 0.3;
// A wide, short stance: skid steering has to drag the tyres sideways, which is easier the closer the axles are.
const TRACK = 0.8;
const AXLE = 0.52;
const RIDE = 0.34;
const TORQUE = 100;
/** Wheel speed at full throttle and the difference added when steering, rad/s. */
const DRIVE = 13;
const STEER = 9;
/** Largest change of a wheel's target speed, rad/s per second. A sudden full throttle would flip the rover over. */
const RAMP = 30;
const SPRING = 2600;
/** Turns the axis of a cylinder from Y to X. */
const ACROSS = quat.fromAxisAngle([0, 0, 1], -Math.PI / 2);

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

    const family = b.newFamily();
    const centre = RIDE + 0.32;
    const chassis = b.compound(
      [
        { shape: { type: 'box', half: [0.42, 0.11, 0.82] }, material: body },
        { shape: { type: 'box', half: [0.3, 0.12, 0.34] }, pos: [0, 0.23, 0.18], material: trim, density: 150 },
      ],
      { at: [0, centre, 0], density: 250, family },
    );
    b.visual(chassis, { type: 'cylinder', radius: 0.012, halfLength: 0.3 }, { pos: [0.28, 0.4, 0.66], material: tyre });
    b.visual(chassis, { type: 'sphere', radius: 0.04 }, { pos: [0.28, 0.72, 0.66], material: hub });

    const wheels = b.memory<{ joint: number; side: number; speed: number }[]>([]);
    // The rover faces -Z, so +X is its right-hand side.
    for (const side of [-1, 1]) {
      for (const end of [-1, 1]) {
        const at: Vec3 = [side * TRACK, RIDE, end * AXLE];
        const mount: Vec3 = [side * 0.55, RIDE, end * AXLE];
        const knuckle = b.box([0.05, 0.07, 0.07], { at: mount, mass: 3, material: hub, family });
        b.slider(chassis, knuckle, mount, [0, 1, 0], { limit: [-0.12, 0.12] });
        const top: Vec3 = [mount[0], centre + 0.16, mount[2]];
        // Preloaded so the rover rests at its built height: a quarter of the sprung weight compresses each spring.
        const load = ((b.bodyMass(chassis) / 4) * 9.81) / SPRING;
        b.spring(chassis, top, knuckle, mount, { stiffness: SPRING, damping: 140, rest: top[1] - mount[1] + load, radius: 0.025, material: trim });

        const wheel = b.compound([{ shape: { type: 'cylinder', radius: WHEEL, halfLength: 0.11 }, rot: ACROSS }], { at, mass: 7, friction: 0.9, family, material: tyre });
        b.visual(wheel, { type: 'box', half: [0.118, 0.2, 0.035] }, { material: hub });
        b.visual(wheel, { type: 'box', half: [0.118, 0.035, 0.2] }, { material: hub });
        wheels.push({ joint: b.hinge(knuckle, wheel, at, [1, 0, 0], { motor: { speed: 0, maxTorque: TORQUE } }), side, speed: 0 });
      }
    }

    const step = RAMP * DEFAULT_PARAMS.dt;
    b.script((rt) => {
      const { x, y } = rt.input;
      for (const wheel of wheels) {
        // Rolling toward -Z turns a wheel negatively about +X. Steering right speeds up the left side.
        const target = -(DRIVE * y - wheel.side * STEER * x);
        wheel.speed += Math.max(-step, Math.min(step, target - wheel.speed));
        rt.setMotorSpeed(wheel.joint, wheel.speed);
      }
    });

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
