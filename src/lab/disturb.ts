// The pull of the mouse on a running variant. It changes velocities before a tick, which every solver takes as the momentum to
// start from, so all variants are disturbed in exactly the same way.
import type { Bodies } from '../cpu/bodies.ts';
import { inverse, mulVec, type Mat3 } from '../math/mat3.ts';
import * as v3 from '../math/vec.ts';
import type { Vec3 } from '../scene/types.ts';
import { pointOf } from './metrics.ts';

/** Critically damped spring between the grabbed point and the mouse. */
const PULL_OMEGA = 2 * Math.PI * 4;
/** Six times the weight of the body: enough to swing a heavy ball about, too little to tear a good solver's chain apart. */
const PULL_MAX_ACCELERATION = 60;

const point = new Float64Array(3);

/** Draws the body-local point towards `target` for one tick of length h. */
export function applyPull(bodies: Bodies, body: number, local: Vec3, target: Vec3, h: number): void {
  const m = bodies.mass[body]!;
  if (m === 0) return;
  const o = 3 * body;
  const { x, v, w, invMass } = bodies;
  pointOf(bodies, body, local, point);
  const r: Vec3 = [point[0]! - x[o]!, point[1]! - x[o + 1]!, point[2]! - x[o + 2]!];
  const spin: Vec3 = [w[o]!, w[o + 1]!, w[o + 2]!];
  const velocity = v3.add([v[o]!, v[o + 1]!, v[o + 2]!], v3.cross(spin, r));
  // Implicit Euler on the spring, so that no step length makes it overshoot.
  const k = PULL_OMEGA ** 2, c = 2 * PULL_OMEGA, soften = 1 / (1 + h * c + h * h * k);
  const change = [0, 1, 2].map((i) => soften * h * (k * (target[i]! - point[i]! - h * velocity[i]!) - c * velocity[i]!)) as Vec3;

  // The impulse J that changes the velocity of the point by `change`: (1/m + [r] I^-1 [r]^T) J = change. The mean moment stands
  // in for the tensor, which only affects how briskly an oblong body turns towards the mouse.
  const turn = bodies.meanInertia[body]! > 0 ? 1 / bodies.meanInertia[body]! : 0;
  const [rx, ry, rz] = r, d = invMass[body]! + turn * v3.dot(r, r);
  const K: Mat3 = [
    d - turn * rx * rx, -turn * rx * ry, -turn * rx * rz,
    -turn * ry * rx, d - turn * ry * ry, -turn * ry * rz,
    -turn * rz * rx, -turn * rz * ry, d - turn * rz * rz,
  ];
  let impulse = mulVec(inverse(K), change);
  const limit = m * PULL_MAX_ACCELERATION * h, size = v3.length(impulse);
  if (size > limit) impulse = v3.scale(impulse, limit / size);
  const torque = v3.cross(r, impulse);
  for (let i = 0; i < 3; i++) {
    v[o + i]! += impulse[i]! * invMass[body]!;
    w[o + i]! += torque[i]! * turn;
  }
}
