import { OrbitCamera } from '../../src/app/camera.ts';
import { Progress } from '../../src/app/progress.ts';
import { Referee, permitted } from '../../src/app/referee.ts';
import { createState, type AppState, type ToolId } from '../../src/app/state.ts';
import { Tools, fitted } from '../../src/app/tools.ts';
import { DEFAULT_TOOL_OPTIONS } from '../../src/app/state.ts';
import { EXERCISE_PLATES, fetchExercises } from '../../src/exercises/list.ts';
import type { ExerciseState } from '../../src/exercises/types.ts';
import * as v3 from '../../src/math/vec.ts';
import { groundHeight } from '../../src/scene/ground.ts';
import type { SceneDef, SceneDesc, SolverParams, Vec3 } from '../../src/scene/types.ts';
import type { SimWorld } from '../../src/sim/types.ts';
import { CpuSim } from './cpu-sim.ts';
import type { Hand, Play } from './hand.ts';

export const WINDOW = { width: 1280, height: 800 };

/** An exercise that is played without a browser. */
export class Trial implements Hand {
  /** Of the application. */
  readonly app: AppState;
  readonly tools: Tools;
  readonly camera = new OrbitCamera();
  readonly referee: Referee;
  readonly input = { x: 0, y: 0, action: false };

  private constructor(private readonly def: SceneDef, readonly sim: CpuSim, private readonly built: SceneDesc['bodies']) {
    const progress = new Progress(null);
    this.app = createState('day', progress.results);
    this.app.scene.value = def;
    this.app.playing.value = !def.still;
    this.referee = new Referee(this.app, progress);
    this.camera.resize(WINDOW.width, WINDOW.height);
    this.camera.floor = groundHeight(sim.scene);
    this.camera.frame(sim.scene.camera, true);
    this.app.toolOptions.value = fitted(DEFAULT_TOOL_OPTIONS, DEFAULT_TOOL_OPTIONS, sim.scene.camera.distance);
    this.tools = new Tools(this.app, this.camera, () => sim as unknown as SimWorld, () => {}, () => {}, this.referee);
    this.referee.begin(def, sim.scene, null, false);
  }

  static async open(id: string): Promise<Trial> {
    await fetchExercises();
    const def = EXERCISE_PLATES.find((d) => d.id === id);
    if (!def) throw new Error(`There is no exercise ${id}.`);
    const scene = def.build({}), built = scene.bodies.map((b) => ({ ...b }));
    return new Trial(def, new CpuSim(scene), built);
  }

  get scene(): { bodies: SceneDesc['bodies'] } { return { bodies: this.built }; }
  get exercise(): ExerciseState { return this.app.exercise.value!; }

  /** One tick, and the frame after it. */
  async tick(): Promise<void> {
    const { sim } = this, { dt } = sim.params;
    if (this.app.playing.value) {
      this.tools.tick(dt);
      sim.scene.update?.({
        time: sim.tick * dt, tick: sim.tick, input: this.input, watched: sim.watched, setBodyVelocity: (b, v, w) => sim.setBodyVelocity(b, v, w),
        setMotorSpeed: (j, s) => sim.setMotorSpeed(j, s), spawn: (s) => void sim.spawn(s), field: (e) => sim.field(e),
      });
      sim.step();
      if (sim.tick % 2 === 0) this.referee.look(sim as unknown as SimWorld, this.tools.held);
    }
    this.tools.update(dt);
    await answers();
  }

  where(body: number): Promise<Vec3> { return Promise.resolve(this.sim.pos(body)); }
  async wait(seconds: number): Promise<void> { for (let i = 0; i < Math.round(seconds / this.sim.params.dt); i++) await this.tick(); }
  tool(id: ToolId): Promise<void> {
    this.app.tool.value = id;
    return Promise.resolve();
  }
  param<K extends keyof SolverParams>(key: K, value: SolverParams[K]): Promise<void> {
    const patch = permitted(this.def, { [key]: value });
    this.sim.setParams(patch);
    return Promise.resolve();
  }
  playing(on: boolean): Promise<void> {
    this.app.playing.value = on;
    return Promise.resolve();
  }
  state(): Promise<Play['ends']> { return Promise.resolve(this.exercise.outcome ? 'solved' : this.exercise.lost ? 'lost' : 'open'); }

  async key(key: string, seconds: number): Promise<void> {
    const { input } = this, set = (on: number): void => {
      if (key === 'w' || key === 's') input.y = on * (key === 'w' ? 1 : -1);
      else if (key === 'a' || key === 'd') input.x = on * (key === 'd' ? 1 : -1);
      else input.action = on === 1;
    };
    set(1);
    await this.wait(seconds);
    set(0);
  }

  async throwAt(point: Vec3, hold = 0): Promise<void> {
    const at = this.project(point);
    this.tools.point(at);
    await this.tick();
    await this.tick();
    await this.tools.begin(at.x, at.y);
    await this.wait(Math.max(hold, 0.05));
    this.tools.end();
    await answers();
  }

  async drag(from: Vec3, way: readonly Vec3[], speed = 0.5, rest = 0.2): Promise<void> {
    const at = this.project(from);
    this.tools.point(at);
    await this.tick();
    if (!(await this.tools.begin(at.x, at.y))) throw new Error(`there is nothing to hold at ${from.map((x) => x.toFixed(2)).join(', ')}`);
    let now = from;
    for (const next of way) {
      const length = v3.distance(now, next), steps = Math.max(1, Math.ceil(length / speed / this.sim.params.dt));
      for (let i = 1; i <= steps; i++) {
        this.lead(v3.lerp(now, next, i / steps));
        await this.tick();
      }
      now = next;
    }
    await this.wait(rest);
    this.tools.end();
    await answers();
  }

  async stroke(from: Vec3, to: Vec3): Promise<void> {
    const a = this.project(from), b = this.project(to);
    this.tools.point(a);
    await this.tick();
    await this.tools.begin(a.x, a.y);
    for (let i = 1; i <= 6; i++) {
      this.tools.move(a.x + ((b.x - a.x) * i) / 6, a.y + ((b.y - a.y) * i) / 6);
      await this.tick();
    }
    this.tools.end();
    await answers();
  }

  /** The pointer goes where the point is seen, and the wheel does the rest. */
  private lead(to: Vec3): void {
    const { eye } = this.camera.state(), { forward } = this.camera.basis(), depth = v3.dot(v3.sub(to, eye), forward);
    const now = v3.dot(v3.sub(this.tools['grabbed']!.target, eye), forward), at = this.project(to);
    this.tools.reel(depth / now);
    this.tools.move(at.x, at.y);
  }

  project(p: Vec3): { x: number; y: number } {
    const { eye, fov } = this.camera.state(), { right, up, forward } = this.camera.basis(), d = v3.sub(p, eye), depth = v3.dot(d, forward) * Math.tan(fov / 2);
    return { x: (WINDOW.width + (WINDOW.height * v3.dot(d, right)) / depth) / 2, y: ((1 - v3.dot(d, up) / depth) * WINDOW.height) / 2 };
  }
}

/** Lets everything happen that waits for the answer to a pick. */
const answers = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

/** Performs a play and tells how it ended. */
export async function perform({ exercise, run }: Pick<Play, 'exercise' | 'run'>): Promise<Trial> {
  const trial = await Trial.open(exercise);
  await run(trial);
  return trial;
}
