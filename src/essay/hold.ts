// One weight on one rope, one time step from rest: the smallest case in which a spring, a remembered force and a growing stiffness differ.

export type Mode = 'spring' | 'memory' | 'growing';

export interface Pass {
  /** Stiffness used in this pass and force remembered from the passes before, N/m and N. */
  k: number;
  lambda: number;
  /** How far the rope gave in this pass, m. */
  C: number;
}

const H = 1 / 60;

/**
 * @param weight N
 * @param stiffness in units of mass / h^2, the stiffness that the inertia of the weight itself has during a step
 */
export function hold(weight: number, stiffness: number, mode: Mode, passes: number, beta = 1): Pass[] {
  const inertia = weight / 9.81 / (H * H);
  /** Where the weight would fall to without the rope (Eq. 2). */
  const y = weight / inertia;
  const out: Pass[] = [];
  let k = stiffness * inertia, lambda = 0;
  for (let n = 0; n < passes; n++) {
    // Lowest point of the cost: inertia (C - y) + k C + lambda = 0.
    const C = (inertia * y - lambda) / (inertia + k);
    out.push({ k, lambda, C });
    if (mode !== 'spring') lambda += k * C; // Eq. 11
    if (mode === 'growing') k += beta * inertia * (C / y); // Eq. 12, with the first fall as the unit of length
  }
  return out;
}
