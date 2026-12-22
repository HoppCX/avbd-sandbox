import type { Quat } from '../scene/types.ts';
import { fromBasis, type ReadonlyQuat } from './quat.ts';
import type { ReadonlyVec3, Vec3 } from './vec.ts';

/** Row-major 3x3 matrix. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];
export type ReadonlyMat3 = Readonly<Mat3>;

export const identity = (): Mat3 => [1, 0, 0, 0, 1, 0, 0, 0, 1];
export const diagonal = (d: ReadonlyVec3): Mat3 => [d[0], 0, 0, 0, d[1], 0, 0, 0, d[2]];
export const fromColumns = (x: ReadonlyVec3, y: ReadonlyVec3, z: ReadonlyVec3): Mat3 => [
  x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2],
];

export function fromQuat(q: ReadonlyQuat): Mat3 {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
}

export const column = (m: ReadonlyMat3, i: 0 | 1 | 2): Vec3 => [m[i], m[(i + 3) as 3 | 4 | 5], m[(i + 6) as 6 | 7 | 8]];

export const add = (a: ReadonlyMat3, b: ReadonlyMat3): Mat3 => [
  a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3], a[4] + b[4], a[5] + b[5], a[6] + b[6], a[7] + b[7], a[8] + b[8],
];

export const scale = (a: ReadonlyMat3, s: number): Mat3 => [
  a[0] * s, a[1] * s, a[2] * s, a[3] * s, a[4] * s, a[5] * s, a[6] * s, a[7] * s, a[8] * s,
];

export function mul(a: ReadonlyMat3, b: ReadonlyMat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

export const mulVec = (m: ReadonlyMat3, v: ReadonlyVec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];

export const transpose = (m: ReadonlyMat3): Mat3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

export const determinant = (m: ReadonlyMat3): number =>
  m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);

/** Throws on a singular matrix, because every caller has a geometric reason to expect an invertible one. */
export function inverse(m: ReadonlyMat3): Mat3 {
  const d = determinant(m);
  if (!Number.isFinite(1 / d)) throw new Error('mat3.inverse: singular matrix');
  const s = 1 / d;
  return [
    (m[4] * m[8] - m[5] * m[7]) * s, (m[2] * m[7] - m[1] * m[8]) * s, (m[1] * m[5] - m[2] * m[4]) * s,
    (m[5] * m[6] - m[3] * m[8]) * s, (m[0] * m[8] - m[2] * m[6]) * s, (m[2] * m[3] - m[0] * m[5]) * s,
    (m[3] * m[7] - m[4] * m[6]) * s, (m[1] * m[6] - m[0] * m[7]) * s, (m[0] * m[4] - m[1] * m[3]) * s,
  ];
}

export interface SymmetricEigen {
  /** Eigenvalues, in the order of the frame's axes. */
  values: Vec3;
  /** Columns are orthonormal eigenvectors forming a right-handed frame: A = V diag(values) V^T. */
  vectors: Mat3;
  /** The same frame as a rotation from principal axes to the input axes. */
  rotation: Quat;
}

/**
 * Eigen-decomposition of a symmetric matrix by cyclic Jacobi rotations. For an inertia tensor, `values` are the
 * principal moments and `rotation` is the orientation of the principal frame.
 */
export function eigenSymmetric(input: ReadonlyMat3): SymmetricEigen {
  const a = [...input];
  const v: number[] = identity();
  const get = (m: number[], r: number, c: number): number => m[3 * r + c] ?? 0;
  const size = Math.max(...input.map(Math.abs));
  for (let sweep = 0; sweep < 32; sweep++) {
    const off = Math.abs(get(a, 0, 1)) + Math.abs(get(a, 0, 2)) + Math.abs(get(a, 1, 2));
    if (off <= 1e-16 * size) break;
    for (let p = 0; p < 2; p++) {
      for (let q = p + 1; q < 3; q++) {
        const apq = get(a, p, q);
        if (apq === 0) continue;
        // Smaller root of t^2 + 2 theta t - 1 = 0, which keeps the rotation below 45 degrees.
        const theta = (get(a, q, q) - get(a, p, p)) / (2 * apq);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) {
          const kp = get(a, k, p);
          const kq = get(a, k, q);
          a[3 * k + p] = c * kp - s * kq;
          a[3 * k + q] = s * kp + c * kq;
        }
        for (let k = 0; k < 3; k++) {
          const pk = get(a, p, k);
          const qk = get(a, q, k);
          a[3 * p + k] = c * pk - s * qk;
          a[3 * q + k] = s * pk + c * qk;
          const vp = get(v, k, p);
          const vq = get(v, k, q);
          v[3 * k + p] = c * vp - s * vq;
          v[3 * k + q] = s * vp + c * vq;
        }
      }
    }
  }
  const x: Vec3 = [get(v, 0, 0), get(v, 1, 0), get(v, 2, 0)];
  const y: Vec3 = [get(v, 0, 1), get(v, 1, 1), get(v, 2, 1)];
  const z: Vec3 = [get(v, 0, 2), get(v, 1, 2), get(v, 2, 2)];
  return {
    values: [get(a, 0, 0), get(a, 1, 1), get(a, 2, 2)],
    // Products of plane rotations from the identity stay right-handed, so no axis flip is needed.
    vectors: fromColumns(x, y, z),
    rotation: fromBasis(x, y, z),
  };
}
