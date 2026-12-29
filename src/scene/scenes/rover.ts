// A four-wheel rover: motorised hinges for wheels, sliding knuckles on springs for suspension, skid steering.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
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

        const wheel = b.sphere(WHEEL, { at, mass: 7, friction: 0.9, family, visible: false });
        const upright = quat.fromAxisAngle([0, 0, 1], -Math.PI / 2);
        b.visual(wheel, { type: 'cylinder', radius: WHEEL, halfLength: 0.11 }, { rot: upright, material: tyre });
        b.visual(wheel, { type: 'box', half: [0.118, 0.2, 0.035] }, { material: hub });
        b.visual(wheel, { type: 'box', half: [0.118, 0.035, 0.2] }, { material: hub });
        wheels.push({ joint: b.hinge(knuckle, wheel, at, [1, 0, 0], { motor: { speed: 0, maxTorque: TORQUE } }), side, speed: 0 });
      }
    }

    const step = RAMP * DEFAULT_PARAMS.dt;
    /** Until somebody takes the wheel, the rover shows the course by itself: over the logs, up the ramp and into the crates. */
    const tour = b.memory({ over: false });
    b.script((rt) => {
      let { x, y } = rt.input;
      tour.over ||= x !== 0 || y !== 0;
      if (!tour.over) [x, y] = [0, rt.time > 0.7 && rt.time < 6.2 ? 0.85 : 0];
      for (const wheel of wheels) {
        // Rolling toward -Z turns a wheel negatively about +X. Steering right speeds up the left side.
        const target = -(DRIVE * y - wheel.side * STEER * x);
        wheel.speed += Math.max(-step, Math.min(step, target - wheel.speed));
        rt.setMotorSpeed(wheel.joint, wheel.speed);
      }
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
