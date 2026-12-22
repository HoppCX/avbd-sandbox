import type { Vec3 } from '../scene/types.ts';

// Vec3 operations that return new arrays: for scene building, tools and other code that is not a hot loop.
// The solver works on flat typed arrays with its own scalar code.

export type { Vec3 };
export type ReadonlyVec3 = readonly [number, number, number];

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => [x, y, z];
export const clone = (a: ReadonlyVec3): Vec3 => [a[0], a[1], a[2]];
export const add = (a: ReadonlyVec3, b: ReadonlyVec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: ReadonlyVec3, b: ReadonlyVec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: ReadonlyVec3, b: ReadonlyVec3): Vec3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
export const scale = (a: ReadonlyVec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
/** a + b s */
export const addScaled = (a: ReadonlyVec3, b: ReadonlyVec3, s: number): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const neg = (a: ReadonlyVec3): Vec3 => [-a[0], -a[1], -a[2]];
export const dot = (a: ReadonlyVec3, b: ReadonlyVec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: ReadonlyVec3, b: ReadonlyVec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const lengthSq = (a: ReadonlyVec3): number => dot(a, a);
export const length = (a: ReadonlyVec3): number => Math.sqrt(dot(a, a));
export const distance = (a: ReadonlyVec3, b: ReadonlyVec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const lerp = (a: ReadonlyVec3, b: ReadonlyVec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
/** Unit vector along a, or `fallback` when a has no usable direction. */
export function normalize(a: ReadonlyVec3, fallback: ReadonlyVec3 = [0, 1, 0]): Vec3 {
  const l = length(a);
  return l > 1e-300 ? scale(a, 1 / l) : clone(fallback);
}
/** Any unit vector perpendicular to the unit vector n. */
export function anyPerpendicular(n: ReadonlyVec3): Vec3 {
  return normalize(Math.abs(n[0]) < 0.7 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0]));
}
