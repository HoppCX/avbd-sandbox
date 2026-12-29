// What somebody can do to solve an exercise. A play is written once, in metres and seconds, and performed twice: by tests/play/cpu-hand.ts in Node, and
// by tools/exercises.mjs with real pointer events in a browser.
import type { ToolId } from '../../src/app/state.ts';
import type { SolverParams, Vec3 } from '../../src/scene/types.ts';

export interface Hand {
  /** Bodies of the scene as it was built, to find them by what they are. */
  readonly scene: { bodies: readonly { pos: Vec3; mass: number; motion: string }[] };
  /** Where a body is now. */
  where(body: number): Promise<Vec3>;
  wait(seconds: number): Promise<void>;
  tool(id: ToolId): Promise<void>;
  /** Throws at what is seen at this point of the world, after holding the button for so many seconds. */
  throwAt(point: Vec3, hold?: number): Promise<void>;
  /** Takes hold of what is seen at `from`, and carries that point along the way, at `speed` m/s. Then rests for `rest` seconds and lets go. */
  drag(from: Vec3, way: readonly Vec3[], speed?: number, rest?: number): Promise<void>;
  /** With standing time, or for a knife or a rope: from one point of the world to another as they are seen, in one stroke. */
  stroke(from: Vec3, to: Vec3): Promise<void>;
  /** Holds a key of the scene for so long. */
  key(key: string, seconds: number): Promise<void>;
  param<K extends keyof SolverParams>(key: K, value: SolverParams[K]): Promise<void>;
  playing(on: boolean): Promise<void>;
  state(): Promise<'solved' | 'lost' | 'open'>;
}

export interface Play {
  exercise: string;
  /** What this play shows: a solution, or something that must not work. */
  name: string;
  /** What comes of it. */
  ends: 'solved' | 'lost' | 'open';
  /** For a solution: the marks it earns at least. */
  marks?: 1 | 2 | 3;
  run(hand: Hand): Promise<void>;
}
