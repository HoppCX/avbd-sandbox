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
