import type { Quat } from '../scene/types.ts';
import { anyPerpendicular, dot, cross, length, normalize as normalizeVec, type ReadonlyVec3, type Vec3 } from './vec.ts';

// Unit quaternions stored x, y, z, w. mul(a, b) applies b first, then a.

export type { Quat };
export type ReadonlyQuat = readonly [number, number, number, number];

export const identity = (): Quat => [0, 0, 0, 1];

export function mul(a: ReadonlyQuat, b: ReadonlyQuat): Quat {
  return [
    a[3] * b[0] + b[3] * a[0] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] + b[3] * a[1] + a[2] * b[0] - a[0] * b[2],
    a[3] * b[2] + b[3] * a[2] + a[0] * b[1] - a[1] * b[0],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export const conj = (q: ReadonlyQuat): Quat => [-q[0], -q[1], -q[2], q[3]];

export function normalize(q: ReadonlyQuat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return l > 1e-300 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : identity();
}

export function rotate(q: ReadonlyQuat, v: ReadonlyVec3): Vec3 {
  const tx = 2 * (q[1] * v[2] - q[2] * v[1]);
  const ty = 2 * (q[2] * v[0] - q[0] * v[2]);
  const tz = 2 * (q[0] * v[1] - q[1] * v[0]);
  return [
    v[0] + q[3] * tx + q[1] * tz - q[2] * ty,
    v[1] + q[3] * ty + q[2] * tx - q[0] * tz,
    v[2] + q[3] * tz + q[0] * ty - q[1] * tx,
  ];
}

export const rotateInv = (q: ReadonlyQuat, v: ReadonlyVec3): Vec3 => rotate([-q[0], -q[1], -q[2], q[3]], v);

/** Rotation by `angle` radians about `axis` (any length). */
export function fromAxisAngle(axis: ReadonlyVec3, angle: number): Quat {
  const n = normalizeVec(axis);
  const s = Math.sin(angle / 2);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(angle / 2)];
}

/** Rotation about the vector r by |r| radians (the exponential map). */
export function fromRotationVector(r: ReadonlyVec3): Quat {
  const angle = length(r);
  if (angle < 1e-12) return normalize([r[0] / 2, r[1] / 2, r[2] / 2, 1]);
  return fromAxisAngle(r, angle);
}

/** Inverse of fromRotationVector, angle in [0, pi]. */
export function toRotationVector(q: ReadonlyQuat): Vec3 {
  const sign = q[3] < 0 ? -1 : 1;
  const s = Math.hypot(q[0], q[1], q[2]);
  const k = s < 1e-12 ? 2 * sign : (2 * sign * Math.atan2(s, sign * q[3])) / s;
  return [q[0] * k, q[1] * k, q[2] * k];
}

/** Shortest rotation that takes the direction `from` to the direction `to`. */
export function fromTo(from: ReadonlyVec3, to: ReadonlyVec3): Quat {
  const a = normalizeVec(from);
  const b = normalizeVec(to);
  const w = 1 + dot(a, b);
  if (w < 1e-9) {
    // Opposite directions: half a turn about any perpendicular axis.
    const p = anyPerpendicular(a);
    return [p[0], p[1], p[2], 0];
  }
  const c = cross(a, b);
  return normalize([c[0], c[1], c[2], w]);
}

/** Rotation whose local x, y, z axes are the given right-handed orthonormal vectors. */
export function fromBasis(x: ReadonlyVec3, y: ReadonlyVec3, z: ReadonlyVec3): Quat {
  // Shepperd's method: divide by the largest component to stay accurate.
  const t = x[0] + y[1] + z[2];
  if (t > 0) {
    const s = 2 * Math.sqrt(t + 1);
    return normalize([(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4]);
  }
  if (x[0] > y[1] && x[0] > z[2]) {
    const s = 2 * Math.sqrt(1 + x[0] - y[1] - z[2]);
    return normalize([s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s]);
  }
  if (y[1] > z[2]) {
    const s = 2 * Math.sqrt(1 + y[1] - x[0] - z[2]);
    return normalize([(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s]);
  }
  const s = 2 * Math.sqrt(1 + z[2] - x[0] - y[1]);
  return normalize([(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s]);
}

/** Intrinsic yaw (Y), then pitch (X), then roll (Z). */
export function fromEuler(yaw: number, pitch: number, roll: number): Quat {
  return mul(mul(fromAxisAngle([0, 1, 0], yaw), fromAxisAngle([1, 0, 0], pitch)), fromAxisAngle([0, 0, 1], roll));
}

/** Spherical interpolation along the shorter arc. */
export function slerp(a: ReadonlyQuat, b: ReadonlyQuat, t: number): Quat {
  let c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const sign = c < 0 ? -1 : 1;
  c *= sign;
  let ka = 1 - t;
  let kb = t;
  if (c < 0.9995) {
    const angle = Math.acos(c);
    const s = Math.sin(angle);
    ka = Math.sin(ka * angle) / s;
    kb = Math.sin(kb * angle) / s;
  }
  kb *= sign;
  return normalize([a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb, a[3] * ka + b[3] * kb]);
}
