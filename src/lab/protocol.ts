// What the page and the solver workers say to each other, and the layout of the frames that travel between them.
//
// The page owns a few buffers per worker. A `step` message hands one over, the worker computes a tick, fills the buffer and hands
// it back. A worker without buffers has nothing to do, so work can never pile up: if the solvers are slower than the display,
// the page simply finds no finished frame and time goes by more slowly.
import type { SceneDesc, SolverParams, Vec3 } from '../scene/types.ts';
import type { LabMethod, MetricDef } from './types.ts';

/** One variant as a worker sees it, in the variant's own coordinates. */
export interface VariantJob {
  /** Without a script: functions cannot travel. The page runs scripts and sends their effects as commands. */
  scene: Omit<SceneDesc, 'update'>;
  marks: Readonly<Record<string, readonly number[]>>;
  method: LabMethod;
  params: SolverParams;
  /** FigureDef.stiffnessUnit */
  stiffnessUnit?: number;
  /** Added to every position on the way out. */
  offset: Vec3;
  /** Written to the colour channel of the body display values. */
  index: number;
}

/** Sets a body's velocity before a tick. `variant` counts within the worker. */
export interface LabCommand {
  variant: number;
  body: number;
  linVel: Vec3;
  angVel?: Vec3;
}

/** The mouse holding a body by the body-local point `local`. */
export interface Pull {
  variant: number;
  body: number;
  local: Vec3;
  target: Vec3;
}

export type ToWorker =
  | { type: 'load'; variants: VariantJob[]; metrics: MetricDef[] }
  /** `epoch` counts resets, so that frames of an abandoned run can be told apart. */
  | { type: 'step'; epoch: number; frame: ArrayBuffer; commands: LabCommand[] }
  /** One patch per variant. Holds for the ticks after those already ordered, and survives a reset. */
  | { type: 'params'; patches: Partial<SolverParams>[] }
  /** Replaces all pulls; an empty list lets go. */
  | { type: 'pull'; pulls: Pull[] }
  | { type: 'reset' };

export type FromWorker =
  | { type: 'ready' }
  | { type: 'frame'; epoch: number; frame: ArrayBuffer }
  /** The worker cannot go on. */
  | { type: 'error'; message: string };

// -------------------------------------------------------------------------------------------------------------------- frames

export const POSE_STRIDE = 8;
export const INFO_STRIDE = 4;

/** Leading words of a variant's block, all f32. */
export const STAT = {
  /** Simulated seconds since the start, at the end of this tick. */
  time: 0,
  /** Computing time of this tick, milliseconds. */
  ms: 1,
  /** 1 once a solver has produced a pose that is not a number. The variant then stays as it last was. */
  diverged: 2,
  /** Metres. */
  penetration: 3,
  jointErrorMax: 4,
  jointErrorSum: 5,
  /** Unbroken hard joints, ropes and rods. */
  jointCount: 6,
  jointsBroken: 7,
  /** Joules. */
  kineticEnergy: 8,
  contacts: 9,
  manifolds: 10,
  COUNT: 11,
} as const;

/** Offsets of one variant's data in a frame, in 32-bit words. */
export interface Block {
  stats: number;
  metrics: number;
  poses: number;
  info: number;
  /** Bit per joint, then bit per spring: 1 is broken. */
  broken: number;
  end: number;
}

export function layoutFrame(scenes: readonly Pick<SceneDesc, 'bodies' | 'joints' | 'springs'>[], metricCount: number): { blocks: Block[]; words: number } {
  let at = 0;
  const blocks = scenes.map((s): Block => {
    const stats = at, metrics = stats + STAT.COUNT, poses = metrics + metricCount;
    const info = poses + POSE_STRIDE * s.bodies.length, broken = info + INFO_STRIDE * s.bodies.length;
    at = broken + Math.ceil((s.joints.length + s.springs.length) / 32);
    return { stats, metrics, poses, info, broken, end: at };
  });
  return { blocks, words: at };
}
