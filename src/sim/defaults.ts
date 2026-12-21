import type { SolverParams } from '../scene/types.ts';

/** Table 2 of the paper where it gives a value. kStart and beta use the normalised units of docs/ARCHITECTURE.md. */
export const DEFAULT_PARAMS: Readonly<SolverParams> = {
  method: 'avbd',
  dt: 1 / 60,
  substeps: 1,
  iterations: 10,
  gravity: [0, -9.81, 0],
  alpha: 0.95,
  beta: 10,
  gamma: 0.99,
  kStart: 1,
  kMax: 1e9,
  vbdStiffness: 1e6,
  stiffnessRescaling: false,
  postStabilize: false,
  frictionScale: 1,
  linearDamping: 0,
  angularDamping: 0.05,
  contactSlop: 0.002,
};
