import type { SolverParams } from '../scene/types.ts';

/**
 * Table 2 of the paper where it gives a value. Contacts have an alpha of their own: light bodies under heavy ones rock themselves
 * apart at 0.95 and calm down at 0.99 (docs/NUMERICS.md). kStart and beta use the normalised units of docs/ARCHITECTURE.md.
 */
export const DEFAULT_PARAMS: Readonly<SolverParams> = {
  method: 'avbd',
  dt: 1 / 60,
  substeps: 1,
  iterations: 10,
  gravity: [0, -9.81, 0],
  alpha: 0.95,
  contactAlpha: 0.99,
  beta: 10,
  gamma: 0.99,
  kStart: 1,
  kMax: 1e10,
  vbdStiffness: 1e6,
  stiffnessRescaling: false,
  postStabilize: false,
  frictionScale: 1,
  linearDamping: 0,
  angularDamping: 0.05,
  contactSlop: 0.002,
};

/**
 * Fixed constants of the stiffness rule, shared by the CPU and GPU solvers. They define the units of kStart and beta, so they
 * are not user parameters. docs/NUMERICS.md has the experiments behind them.
 */
export const NUMERICS = {
  /** m/s^2. A row that carries the load F starts with a stiffness that gives an error of refAcceleration * h^2 under F. */
  refAcceleration: 10,
  /**
   * The same for contacts, and for a locked joint across its load. Softer, because the load of an impact says nothing about the next
   * step (10 makes collapses explode) and because a joint that is as stiff across its load as along it keeps the load from swinging.
   */
  contactRefAcceleration: 100,
  /** Error (m, rad or volume strain) at which the ramp adds beta * S per iteration. */
  rampLength: 1,
  /** Upper limit of the warm-started stiffness, in natural units of the row. */
  contactWarmCap: 3,
  jointWarmCap: 10,
  /** Large but finite bound on every multiplier ("Bounding the Dual Variables"), N or N m. */
  lambdaMax: 1e12,
} as const;
