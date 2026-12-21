/**
 * Free rotation of a rigid body over one step.
 *
 * The inertial target y (Eq. 2) continues the motion a body would have without forces. For the angular part this is not a
 * constant angular velocity: it is constant angular momentum L = I w, and w changes because the inertia tensor turns with
 * the body. Leaving the gyroscopic term out makes a thrown plate spin like a ball.
 *
 * A step stores the average angular velocity between two orientations, so its momentum belongs to the middle of the step.
 * Carrying L from the middle of the last step to the middle of the next one, in the body frame with J = diag(inertia):
 *
 *     J w1 + h/2 w1 x J w1  =  J w0 - h/2 w0 x J w0
 *
 * This is the symmetric (time-reversible) discretisation of Euler's equations. It is implicit in w1, which three Newton
 * steps from w0 resolve. If the step is far too large for the spin rate, Newton may land on a spurious root, so the
 * rotational energy is capped at its old value: the prediction can never add energy.
 *
 * All vectors are in the body (principal) frame. Reads and overwrites w[0..2].
 */
export function gyroscopicStep(jx: number, jy: number, jz: number, h: number, w: Float64Array): void {
  const w0x = w[0];
  const w0y = w[1];
  const w0z = w[2];
  const e0 = jx * w0x * w0x + jy * w0y * w0y + jz * w0z * w0z;
  if (e0 === 0) return;
  const c = 0.5 * h;
  // w x J w, using that J is diagonal.
  const dx = c * (jz - jy);
  const dy = c * (jx - jz);
  const dz = c * (jy - jx);
  const lx = jx * w0x - dx * w0y * w0z;
  const ly = jy * w0y - dy * w0z * w0x;
  const lz = jz * w0z - dz * w0x * w0y;
  let x = w0x;
  let y = w0y;
  let z = w0z;
  for (let i = 0; i < 3; i++) {
    const gx = jx * x + dx * y * z - lx;
    const gy = jy * y + dy * z * x - ly;
    const gz = jz * z + dz * x * y - lz;
    // Jacobian: diag(J) plus the derivatives of the products above. Solved by Cramer's rule.
    const a01 = dx * z;
    const a02 = dx * y;
    const a10 = dy * z;
    const a12 = dy * x;
    const a20 = dz * y;
    const a21 = dz * x;
    const c00 = jy * jz - a12 * a21;
    const c01 = a12 * a20 - a10 * jz;
    const c02 = a10 * a21 - jy * a20;
    const det = jx * c00 + a01 * c01 + a02 * c02;
    if (!(Math.abs(det) > 1e-6 * jx * jy * jz)) break;
    const inv = 1 / det;
    x -= inv * (c00 * gx + (a02 * a21 - a01 * jz) * gy + (a01 * a12 - a02 * jy) * gz);
    y -= inv * (c01 * gx + (jx * jz - a02 * a20) * gy + (a02 * a10 - jx * a12) * gz);
    z -= inv * (c02 * gx + (a01 * a20 - jx * a21) * gy + (jx * jy - a01 * a10) * gz);
  }
  const e1 = jx * x * x + jy * y * y + jz * z * z;
  const s = e1 > e0 ? Math.sqrt(e0 / e1) : 1;
  w[0] = x * s;
  w[1] = y * s;
  w[2] = z * s;
}
