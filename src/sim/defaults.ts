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
  /** m/s^2. The usual size of the acceleration that a link has to give its load; turns a load into a mass where only the load is known. */
  refAcceleration: 10,
  /** m/s^2. A contact that carries the load F starts with a stiffness that gives an error of contactRefAcceleration * h^2 under F. */
  contactRefAcceleration: 100,
  /**
   * m/s^2. A joint, rope or rod starts with the stiffness m / h^2 of the mass m that hangs on it (sim/carried-mass.ts). The mean force F it
   * carries corrects m to lie between F / heldAccelerationMax and F / heldAccelerationMin, for loads that arrive through contacts and for
   * loops, where the links alone do not tell the mass. The momentary force must not enter: stiffness that follows its noise pumps energy.
   */
  heldAccelerationMin: 3,
  heldAccelerationMax: 30,
  /** s. Time constant of that mean. */
  loadTime: 0.2,
  /** Stiffness of a locked joint across its load, as a share of that along it. As stiff as along it, the joint keeps the load from swinging. */
  acrossShare: 0.05,
  /**
   * m. A penetration deeper than this is what an impact has left. contactAlpha would take seconds to repair it, so the part beyond is
   * regularised with alpha like every other constraint. Contacts at rest, for which contactAlpha is meant, are less deep.
   */
  deepPenetration: 0.01,
  /** m/s. Bounds what this adds to the speed of the repair, so that bodies which overlap by a lot still come apart gently. */
  repairSpeed: 0.15,
  /** Error (m, rad or volume strain) at which the ramp adds beta * S per iteration. */
  rampLength: 1,
  /** Upper limit of the warm-started stiffness, in natural units of the row. */
  contactWarmCap: 3,
  jointWarmCap: 10,
  /** Large but finite bound on every multiplier ("Bounding the Dual Variables"), N or N m. */
  lambdaMax: 1e12,
} as const;
