// A four-wheel rover: motorised hinges for wheels, sliding knuckles on springs for suspension, skid steering.

import type { SceneBuilder } from '../builder.ts';
import type { SceneRuntime, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';

const WHEEL = 0.3;
// A wide, short stance: skid steering has to drag the tyres sideways, which is easier the closer the axles are.
/** Half the distance between the wheels of an axle. */
export const TRACK = 0.8;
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
/** Height of the chassis above the ground on which the rover stands. */
export const CENTRE = RIDE + 0.32;

export interface RoverOptions {
  /** A point of the ground on which it stands, facing -Z. */
  at: Vec3;
  materials: { body: number; trim: number; tyre: number; hub: number };
  /** Wheel speed at full throttle, rad/s. */
  drive?: number;
  /** The most that a wheel's motor gives, N m. */
  torque?: number;
  /** Who is at the wheel, if not the visitor: steering to the right and throttle, -1..1. */
  driver?: (rt: SceneRuntime) => { x: number; y: number };
}

/** Drives by the keys of the scene. `parts`: all its bodies, the chassis first. */
export function drivenRover(b: SceneBuilder, { at: [X, Y, Z], materials: { body, trim, tyre, hub }, drive = DRIVE, torque = TORQUE, driver = (rt) => rt.input }: RoverOptions): { chassis: number; wheels: number[]; parts: number[] } {
  const family = b.newFamily();
  const centre = Y + CENTRE, ride = Y + RIDE;
  const chassis = b.compound(
    [
      { shape: { type: 'box', half: [0.42, 0.11, 0.82] }, material: body },
      { shape: { type: 'box', half: [0.3, 0.12, 0.34] }, pos: [0, 0.23, 0.18], material: trim, density: 150 },
    ],
    { at: [X, centre, Z], density: 250, family },
  );
  b.visual(chassis, { type: 'cylinder', radius: 0.012, halfLength: 0.3 }, { pos: [0.28, 0.4, 0.66], material: tyre });
  b.visual(chassis, { type: 'sphere', radius: 0.04 }, { pos: [0.28, 0.72, 0.66], material: hub });

  const tyres: number[] = [], parts = [chassis];
  const wheels = b.memory<{ joint: number; side: number; speed: number }[]>([]);
  // The rover faces -Z, so +X is its right-hand side.
  for (const side of [-1, 1]) {
    for (const end of [-1, 1]) {
      const at: Vec3 = [X + side * TRACK, ride, Z + end * AXLE];
      const mount: Vec3 = [X + side * 0.55, ride, Z + end * AXLE];
      const knuckle = b.box([0.05, 0.07, 0.07], { at: mount, mass: 3, material: hub, family });
      b.slider(chassis, knuckle, mount, [0, 1, 0], { limit: [-0.12, 0.12] });
      const top: Vec3 = [mount[0], centre + 0.16, mount[2]];
      // Preloaded so the rover rests at its built height: a quarter of the sprung weight compresses each spring.
      const load = ((b.bodyMass(chassis) / 4) * 9.81) / SPRING;
      b.spring(chassis, top, knuckle, mount, { stiffness: SPRING, damping: 140, rest: top[1] - mount[1] + load, radius: 0.025, material: trim });

      const wheel = b.compound([{ shape: { type: 'cylinder', radius: WHEEL, halfLength: 0.11 }, rot: ACROSS }], { at, mass: 7, friction: 0.9, family, material: tyre });
      b.visual(wheel, { type: 'box', half: [0.118, 0.2, 0.035] }, { material: hub });
      b.visual(wheel, { type: 'box', half: [0.118, 0.035, 0.2] }, { material: hub });
      tyres.push(wheel);
      parts.push(knuckle, wheel);
      wheels.push({ joint: b.hinge(knuckle, wheel, at, [1, 0, 0], { motor: { speed: 0, maxTorque: torque } }), side, speed: 0 });
    }
  }

  const step = RAMP * DEFAULT_PARAMS.dt;
  b.script((rt) => {
    const { x, y } = driver(rt);
    for (const wheel of wheels) {
      // Rolling toward -Z turns a wheel negatively about +X. Steering right speeds up the left side.
      const target = -(drive * y - wheel.side * STEER * x);
      wheel.speed += Math.max(-step, Math.min(step, target - wheel.speed));
      rt.setMotorSpeed(wheel.joint, wheel.speed);
    }
  });
  return { chassis, wheels: tyres, parts };
}
