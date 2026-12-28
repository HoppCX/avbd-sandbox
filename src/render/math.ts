// Camera and shadow-cascade geometry. Matrices are column-major, clip space is WebGPU's (z in 0..1).

import type { Vec3 } from '../scene/types.ts';
import type { CameraState } from './types.ts';

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a: Vec3): Vec3 => scale(a, 1 / Math.max(1e-12, length(a)));

export interface CameraFrame {
  eye: Vec3;
  forward: Vec3;
  /** Unit right / up. */
  right: Vec3;
  up: Vec3;
  /** Tangents of the half angles. */
  tanX: number;
  tanY: number;
  near: number;
  /** Distance from the eye to the orbit target: the renderer's sense of how big the scene is. */
  focus: number;
  viewProj: Float32Array;
  /** Inward planes (n, d) with n.p + d >= 0 inside: left, right, bottom, top, near. */
  planes: Float32Array;
}

/** Reversed-Z perspective with the far plane at infinity: depth = near / viewDepth, so precision holds from millimetres to kilometres. */
export function cameraFrame(cam: CameraState, aspect: number): CameraFrame {
  const toTarget = sub(cam.target, cam.eye);
  const focus = Math.max(0.05, length(toTarget));
  const forward = normalize(toTarget);
  // Looking straight along `up` leaves the right vector undefined; any perpendicular will do.
  let right = cross(forward, cam.up);
  if (length(right) < 1e-5) right = cross(forward, Math.abs(forward[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]);
  right = normalize(right);
  const up = cross(right, forward);
  const tanY = Math.tan(cam.fov / 2), tanX = tanY * aspect;
  const near = Math.min(0.1, Math.max(0.005, focus * 0.01));

  const m = new Float32Array(16);
  const row = (r: number, v: Vec3, s: number): void => {
    for (let c = 0; c < 3; c++) m[c * 4 + r] = v[c]! * s;
    m[12 + r] = -dot(v, cam.eye) * s;
  };
  row(0, right, 1 / tanX);
  row(1, up, 1 / tanY);
  m[14] = near; // clip z is the constant `near`
  row(3, forward, 1);

  const planes = new Float32Array(20);
  const plane = (i: number, n: Vec3, through: Vec3): void => {
    const u = normalize(n);
    planes.set([...u, -dot(u, through)], i * 4);
  };
  plane(0, add(scale(forward, tanX), right), cam.eye);
  plane(1, sub(scale(forward, tanX), right), cam.eye);
  plane(2, add(scale(forward, tanY), up), cam.eye);
  plane(3, sub(scale(forward, tanY), up), cam.eye);
  plane(4, forward, add(cam.eye, scale(forward, near)));
  return { eye: cam.eye, forward, right, up, tanX, tanY, near, focus, viewProj: m, planes };
}

export const CASCADES = 3;

export interface Cascade {
  matrix: Float32Array;
  /** World size of one shadow-map texel. */
  texel: number;
  /** Half width of the covered square, metres. */
  extent: number;
  /** Depth covered by 0..1, metres. */
  depth: number;
  /** View distance up to which this cascade is meant to be used. */
  far: number;
}

/** Light-space axes: x and y span the shadow map, z points away from the light, so depth grows along the rays. */
export function lightBasis(sun: Vec3): { x: Vec3; y: Vec3; z: Vec3 } {
  const z = scale(normalize(sun), -1);
  const x = normalize(cross(Math.abs(z[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0], z));
  return { x, y: cross(z, x), z };
}

/**
 * Cascades that do not shimmer. Each covers the bounding *sphere* of its slice of the view frustum, so its size does not
 * depend on where the camera looks; the size is rounded up to quarter-octaves, so slow zooming changes it rarely; and the
 * centre moves in whole texels.
 */
export function fitCascades(cam: CameraFrame, sun: Vec3, resolution: number): Cascade[] {
  const basis = lightBasis(sun);
  const last = Math.max(30, cam.focus * 9);
  const splits = [cam.focus * 1.15, cam.focus * 2.8, last];
  const k2 = cam.tanX ** 2 + cam.tanY ** 2;
  let z0 = cam.near;
  return splits.map((split) => {
    const z1 = Math.max(split, z0 * 1.01);
    // Smallest sphere through the slice's corners, centred on the view axis.
    const centred = Math.min(z1, ((z0 + z1) * (1 + k2)) / 2);
    const radius = Math.hypot(z1 - centred, z1 * Math.sqrt(k2));
    const extent = 2 ** (Math.ceil(Math.log2(radius * 1.02) * 4) / 4);
    const texel = (2 * extent) / resolution;
    const centre = add(cam.eye, scale(cam.forward, centred));
    const cx = Math.round(dot(centre, basis.x) / texel) * texel;
    const cy = Math.round(dot(centre, basis.y) / texel) * texel;
    // Tall casters between the light and the slice still matter, so the depth range is generous. 32-bit depth can afford it.
    const depth = 2 * (extent + Math.max(60, cam.focus * 4));
    const cz = dot(centre, basis.z);
    const m = new Float32Array(16);
    for (let c = 0; c < 3; c++) {
      m[c * 4] = basis.x[c]! / extent;
      m[c * 4 + 1] = basis.y[c]! / extent;
      m[c * 4 + 2] = basis.z[c]! / depth;
    }
    m[12] = -cx / extent;
    m[13] = -cy / extent;
    m[14] = 0.5 - cz / depth;
    m[15] = 1;
    z0 = z1;
    return { matrix: m, texel, extent, depth, far: z1 };
  });
}

/** Column-major matrix times a point. */
export function transformPoint(m: ArrayLike<number>, p: Vec3): [number, number, number, number] {
  const r = (i: number): number => m[i]! * p[0] + m[i + 4]! * p[1] + m[i + 8]! * p[2] + m[i + 12]!;
  return [r(0), r(1), r(2), r(3)];
}

/**
 * Pixels of the internal picture at Resolution 1: a little more than a 14-inch laptop has. On a larger screen the difference is hard to see, but
 * the pixels cost their share of time and memory all the same.
 */
const COMFORTABLE = 6_000_000;

/**
 * Internal resolution for a canvas. `renderScale` is relative to the canvas, up to a comfortable number of pixels. Asking for more than 1 raises
 * that limit too. `most` is the number of pixels that fit into memory, `side` the longest side a texture may have. `share` shrinks the result, see
 * Quality.scale.
 */
export function internalSize([width, height]: readonly [number, number], renderScale: number, most: number, side: number, share = 1): [number, number] {
  const wanted = Math.min(2, Math.max(0.25, renderScale));
  const pixels = Math.min(most, COMFORTABLE * Math.max(1, wanted) ** 2);
  const scale = share * Math.min(wanted, Math.sqrt(pixels / (width * height)), side / Math.max(width, height));
  return [Math.max(2, Math.round(width * scale)), Math.max(2, Math.round(height * scale))];
}
