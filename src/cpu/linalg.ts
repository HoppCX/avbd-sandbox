// Small dense solves for the primal block (Eq. 4). Matrices are full row-major arrays of which only the lower triangle is
// read. Everything is stored in the caller's array type, so a Float32Array scratch reproduces f32 rounding.

/** f64 for reference runs; f32 to study what the GPU will do. */
export type RealArray = Float64Array | Float32Array;

export type Precision = 'f64' | 'f32';

export function realArray(precision: Precision, length: number): RealArray {
  return precision === 'f64' ? new Float64Array(length) : new Float32Array(length);
}

/**
 * Solves H x = f in place for a symmetric positive definite n x n matrix stored with row stride `stride`, by LDL^T without
 * pivoting (Sec. 3.5). On return f holds x and H holds the factors. Returns false when a pivot is not positive.
 */
export function solveLdlt(H: RealArray, stride: number, n: number, f: RealArray): boolean {
  for (let j = 0; j < n; j++) {
    let d = H[j * stride + j];
    for (let k = 0; k < j; k++) {
      const l = H[j * stride + k];
      d -= l * l * H[k * stride + k];
    }
    if (!(d > 0)) return false;
    H[j * stride + j] = d;
    for (let i = j + 1; i < n; i++) {
      let s = H[i * stride + j];
      for (let k = 0; k < j; k++) s -= H[i * stride + k] * H[j * stride + k] * H[k * stride + k];
      H[i * stride + j] = s / d;
    }
  }
  for (let i = 1; i < n; i++) {
    let s = f[i];
    for (let k = 0; k < i; k++) s -= H[i * stride + k] * f[k];
    f[i] = s;
  }
  for (let i = 0; i < n; i++) f[i] /= H[i * stride + i];
  for (let i = n - 2; i >= 0; i--) {
    let s = f[i];
    for (let k = i + 1; k < n; k++) s -= H[k * stride + i] * f[k];
    f[i] = s;
  }
  return true;
}

/** The J with exp(r + d) = exp(J d) exp(r) for small d: how a body turns in the world when its rotation vector r changes. */
export function leftJacobian(x: number, y: number, z: number, J: Float64Array): void {
  const t2 = x * x + y * y + z * z;
  const t = Math.sqrt(t2);
  const a = t > 1e-3 ? (1 - Math.cos(t)) / t2 : 0.5;
  const b = t > 1e-3 ? (1 - Math.sin(t) / t) / t2 : 1 / 6;
  J[0] = 1 - b * (y * y + z * z);
  J[1] = b * x * y - a * z;
  J[2] = b * x * z + a * y;
  J[3] = b * x * y + a * z;
  J[4] = 1 - b * (x * x + z * z);
  J[5] = b * y * z - a * x;
  J[6] = b * x * z - a * y;
  J[7] = b * y * z + a * x;
  J[8] = 1 - b * (x * x + y * y);
}

/** Puts J d in the place of the turn, the last three unknowns, in f and in the lower triangle of the 6x6 matrix H. */
export function changeTurn(H: RealArray, f: RealArray, J: Float64Array): void {
  // J^T times the last three rows of H, which are completed by symmetry.
  const T = new Float64Array(18);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 6; c++) {
      for (let k = 0; k < 3; k++) T[6 * r + c] += J[3 * k + r] * (3 + k >= c ? H[6 * (3 + k) + c] : H[6 * c + 3 + k]);
    }
  }
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) H[6 * (3 + r) + c] = T[6 * r + c];
    for (let c = 0; c <= r; c++) H[6 * (3 + r) + 3 + c] = T[6 * r + 3] * J[c] + T[6 * r + 4] * J[3 + c] + T[6 * r + 5] * J[6 + c];
  }
  const [x, y, z] = [f[3], f[4], f[5]];
  for (let r = 0; r < 3; r++) f[3 + r] = J[r] * x + J[3 + r] * y + J[6 + r] * z;
}
