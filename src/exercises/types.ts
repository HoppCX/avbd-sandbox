// What an exercise is: a scene, a goal that can be read in a few seconds, the tools it may be solved with, and a judge that looks at a few bodies.
//
// `ExerciseInfo` is on the page from the start, because the index shows it. The scene and the judge (`ExerciseWork`) are fetched when the first
// exercise is opened. src/app/referee.ts runs them.
import type { ToolId, ToolOptions } from '../app/state.ts';
import type { SceneDesc, SolverParams, Vec3 } from '../scene/types.ts';
import type { SimStats } from '../sim/types.ts';

export interface Score {
  /**
   * What counts, and the less of it the better. 'moves': strokes of the tools. 'seconds': simulated time since the first stroke. 'value': what the
   * judge says. All of it goes back when time does, so what counts is the run that stands in the end.
   */
  of: 'moves' | 'seconds' | 'value';
  /** Singular and plural: "1 ball", "2 balls". */
  unit: readonly [string, string];
  /** The most that still earns three marks, and two. */
  three: number;
  two: number;
}

export interface ExerciseInfo {
  /** 'ex-' and a word. Stands in addresses, so it never changes. */
  id: string;
  title: string;
  /** What to do, as a command that is understood at once. No full stop. */
  goal: string;
  /** One or two sentences more: what lies ready, what is not allowed. */
  text: string;
  /** Where to begin, without giving it away. */
  hint: string;
  /** The same for fingers, if it names a button, a wheel or a key. */
  touch?: string;
  /** The tools there are, the first one in the hand at the start, and how many strokes of each. All others are put away. */
  tools: Partial<Record<ToolId, number>>;
  /** Settings of these tools. They cannot be changed. */
  options?: { [T in keyof ToolOptions]?: Partial<ToolOptions[T]> };
  /** While time stands still pieces may be set and moved, as on a blank plate. Otherwise the hand can do nothing then. */
  building?: boolean;
  /** Opens with time standing still. */
  still?: boolean;
  /** Settings of the solver that may be changed. */
  params?: readonly (keyof SolverParams)[];
  /** As in SceneDef. */
  keys?: readonly string[];
  score: Score;
  /** Scenes that send their visitors here. */
  fits: readonly string[];
  /** Under the stamp: something was to be done, or to be shown. */
  shown?: boolean;
}

/** What a judge gets to see, a few ticks after it was so. */
export interface Look {
  readonly tick: number;
  readonly time: number;
  /** Simulated seconds since the last look. */
  readonly dt: number;
  /** Centre of mass of one of the watched bodies, and where it was built. */
  at(body: number): Vec3;
  from(body: number): Vec3;
  /** Speed of a watched body, m/s, from its last two places. */
  speed(body: number): number;
  /** The body in the visitor's hand, or -1. */
  readonly held: number;
  /** Strokes so far, all together and with one tool. */
  strokes(tool?: ToolId): number;
  readonly params: Readonly<SolverParams>;
  readonly stats: Readonly<SimStats>;
}

export interface Verdict {
  /** How far it is, 0..1. The mark in front of the goal fills with it. */
  fill: number;
  done?: boolean;
  /** It cannot be done any more, and why, as a sentence. */
  lost?: string;
  /** A few words on how it stands: "870 kg". */
  say?: string;
  /** For a score of 'value'. */
  value?: number;
}

/** Plain data. Whatever a judge writes into it goes back when time does. */
export type Notes = Record<string, number | string | boolean | number[]>;

export interface Setup {
  scene: SceneDesc;
  /** Bodies the judge wants to know about, at most 32. */
  watch: readonly number[];
  /** Bodies that no tool can hold, move, link or take away. */
  fixed?: readonly number[];
  judge(look: Look, notes: Notes): Verdict;
}

export interface ExerciseWork {
  build(): Setup;
}

export interface Outcome {
  value: number;
  /** One to three. */
  marks: 1 | 2 | 3;
}

/** What the interface shows of the exercise that is open. */
export interface ExerciseState {
  readonly info: ExerciseInfo;
  /** As printed, from 1. */
  readonly number: number;
  readonly fill: number;
  readonly say: string;
  /** Strokes that are left, for tools that have only so many. */
  readonly left: Partial<Record<ToolId, number>>;
  readonly outcome: Readonly<Outcome> | null;
  /** The visitor had never done better before. */
  readonly best: boolean;
  /** Why it cannot be done any more. */
  readonly lost: string | null;
  /** There is a stroke to take back. */
  readonly touched: boolean;
  /** The result of somebody who has sent a link. */
  readonly rival: number | null;
}
