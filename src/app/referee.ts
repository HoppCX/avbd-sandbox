// Watches over an exercise: which tools there are and how often, what the judge says to the latest measurement, and what comes of it.
//
// The judge only sees where a few bodies were some ticks ago (SceneDesc.watch), so nothing ever waits for the graphics card. Everything that is written
// down on the way lies in SceneDesc.memory, which goes back when time does: whoever rewinds has not done yet what came later.
import { exerciseNumber, findExercise, setupOf } from '../exercises/list.ts';
import { marksFor } from '../exercises/score.ts';
import type { ExerciseInfo, ExerciseState, Look, Notes, Outcome, Setup } from '../exercises/types.ts';
import * as v3 from '../math/vec.ts';
import type { SceneDef, SceneDesc, SolverParams, Vec3 } from '../scene/types.ts';
import type { Mark, SimWorld } from '../sim/types.ts';
import type { Progress } from './progress.ts';
import type { AppState, ToolId, ToolOptions } from './state.ts';

const KEY = 'beat';
/** The longest time in seconds that one look may count for: after a break nobody knows what has been so meanwhile. */
const LONGEST_LOOK = 0.25;

/** The result that a link asks to beat. */
export function rivalInHash(hash: string): number | null {
  const text = new URLSearchParams(hash.replace(/^#/, '')).get(KEY), value = Number(text);
  return text && Number.isFinite(value) && value >= 0 ? value : null;
}
export const rivalHash = (value: number): string => `&${KEY}=${Number(value.toFixed(1))}`;

/** Changes to the solver that a scene allows. In an exercise, gravity is not for the visitor to turn off. */
export function permitted(def: SceneDef, params: Partial<SolverParams>): Partial<SolverParams> {
  const info = findExercise(def.id);
  return info ? Object.fromEntries(Object.entries(params).filter(([key]) => info.params?.includes(key as keyof SolverParams))) : params;
}

interface Book { how: '' | 'solved' | 'lost'; value: number; why: string; fill: number; say: string }
const blank = (): { notes: Notes; book: Book } => ({ notes: {}, book: { how: '', value: 0, why: '', fill: 0, say: '' } });

interface Stroke { tool: ToolId; mark: Mark }

export class Referee {
  private info: ExerciseInfo | null = null;
  private setup: Setup | null = null;
  /** Part of the world's memory. What the judge has written down, and what has come of it. Always replaced as a whole when time goes back. */
  private memory = blank();
  private strokes: Stroke[] = [];
  /** The tick to which a stroke is being taken back. */
  private reverted = -1;
  private rival: number | null = null;
  /** The settings of the visitor's tools from before. */
  private stash: Readonly<ToolOptions> | null = null;
  private places = new Map<number, { tick: number; at: Vec3; speed: number }>();
  private best = false;

  constructor(private readonly state: AppState, private readonly progress: Progress) {}

  get active(): boolean { return this.info !== null; }

  // -------------------------------------------------------------------------------------------------------------- beginning and end

  /** Another world is about to come. Gives the tools back as they were. */
  end(): void {
    if (this.stash) this.state.toolOptions.value = this.stash;
    this.stash = null;
    this.info = this.setup = null;
    this.strokes = [];
    this.state.exercise.value = null;
  }

  /** `again`: the same exercise from the start, with the tool in the hand that was there. */
  begin(def: SceneDef, scene: SceneDesc, rival: number | null, again: boolean): void {
    const info = findExercise(def.id), setup = setupOf(scene), { state } = this;
    if (!info || !setup) return;
    this.info = info;
    this.setup = setup;
    this.places.clear();
    this.memory = blank();
    scene.memory = [...(scene.memory ?? []), this.memory];
    this.strokes = [];
    this.rival = rival;
    this.best = false;
    const before = (this.stash = state.toolOptions.peek());
    if (info.options) state.toolOptions.value = { ...before, ...Object.fromEntries(Object.entries(info.options).map(([tool, patch]) => [tool, { ...before[tool as keyof ToolOptions], ...patch }])) };
    if (!again || !this.has(state.tool.peek())) {
      const [first] = Object.keys(info.tools) as ToolId[];
      if (first) state.tool.value = first;
      state.ui.toolOptionsOpen.value = false;
    }
    if (info.params) state.ui.inspector.value = 'solver';
    this.publish();
  }

  // --------------------------------------------------------------------------------------------------------------- rules for tools

  /** Whether there is such a tool here at all. */
  has(tool: ToolId): boolean { return !this.info || this.info.tools[tool] !== undefined; }
  /** Strokes left. */
  left(tool: ToolId): number { return this.info ? (this.info.tools[tool] ?? 0) - this.count(tool) : Infinity; }
  /** Whether a tool may hold, move or link this body. */
  touches(body: number): boolean { return !this.setup?.fixed?.includes(body); }
  /** Whether pieces may be set and moved while time stands still. */
  get building(): boolean { return !this.info || this.info.building === true; }

  acted(tool: ToolId, mark: Mark): void {
    if (!this.info) return;
    this.strokes.push({ tool, mark });
    this.publish();
  }

  /** A stroke and all that came after it has been taken back, or came to nothing. */
  undone(mark: Mark): void {
    const at = this.strokes.findIndex((s) => s.mark === mark);
    if (at < 0) return;
    this.strokes.length = at;
    this.reverted = mark.tick;
    this.publish();
  }

  /** The world goes on from the end of an earlier tick. `present`: it was the latest one, and nothing is lost. */
  returned(tick: number, present: boolean): void {
    if (!this.info) return;
    // The way back to a mark: undone() has sorted out the strokes, also those of the same tick.
    const known = this.reverted === tick;
    this.reverted = -1;
    if (!present && !known) this.strokes = this.strokes.filter((s) => s.mark.tick < tick);
    this.places.clear();
    this.publish();
  }

  // ------------------------------------------------------------------------------------------------------------------- judging

  /** Whenever there is a new measurement. */
  look(world: SimWorld, held: number): void {
    const { info, setup } = this, { notes, book } = this.memory, { watched, stats, scene } = world;
    if (!info || !setup || !watched || watched.size === 0 || book.how !== '') return;
    const { tick } = stats, { dt: step } = world.params, before = Number(notes.seen ?? 0);
    if (tick <= before) return;
    notes.seen = tick;
    for (const [body, at] of watched) {
      const last = this.places.get(body);
      this.places.set(body, { tick, at, speed: last && tick > last.tick ? v3.distance(at, last.at) / ((tick - last.tick) * step) : 0 });
    }
    const start = this.strokes[0]?.mark.tick ?? tick;
    const view: Look = {
      tick, time: tick * step, dt: Math.min(LONGEST_LOOK, (tick - before) * step), held, params: world.params, stats,
      at: (body) => watched.get(body) ?? scene.bodies[body]!.pos,
      from: (body) => scene.bodies[body]!.pos,
      speed: (body) => this.places.get(body)?.speed ?? 0,
      strokes: (tool) => (tool ? this.count(tool) : this.strokes.length),
    };
    const verdict = setup.judge(view, notes);
    book.fill = Math.min(1, Math.max(0, verdict.done ? 1 : verdict.fill));
    book.say = verdict.say ?? '';
    if (verdict.done) {
      const { score } = info;
      const value = score.of === 'moves' ? this.strokes.length : score.of === 'seconds' ? Math.max(0, tick - start) * step : verdict.value ?? 0;
      book.how = 'solved';
      book.value = value;
      this.best = this.progress.add(info.id, { value, marks: marksFor(score, value) });
    } else if (verdict.lost) {
      book.how = 'lost';
      book.why = verdict.lost;
    }
    this.publish();
  }

  /** What a link should ask others to beat. */
  get result(): number | null { return this.info && this.memory.book.how === 'solved' ? this.memory.book.value : null; }
  /** Stays in the address, so that a reload does not lose it. */
  get asked(): number | null { return this.info ? this.rival : null; }

  private count(tool: ToolId): number { return this.strokes.reduce((n, s) => n + (s.tool === tool ? 1 : 0), 0); }

  private publish(): void {
    const { info, state } = this, { how, value, why, fill, say } = this.memory.book;
    if (!info) return;
    const limited = (Object.entries(info.tools) as [ToolId, number][]).filter(([, most]) => Number.isFinite(most));
    const next: ExerciseState = {
      info, number: exerciseNumber(info.id), fill, say, rival: this.rival, best: this.best, touched: this.strokes.length > 0,
      left: Object.fromEntries(limited.map(([tool]) => [tool, Math.max(0, this.left(tool))])),
      outcome: how === 'solved' ? ({ value, marks: marksFor(info.score, value) } satisfies Outcome) : null, lost: how === 'lost' ? why : null,
    };
    if (JSON.stringify(next) !== JSON.stringify(state.exercise.peek())) state.exercise.value = next;
  }
}
