// The page's side of the Lab: hands ticks to the solver workers ahead of time and takes the finished ones, one per call.
import type { SceneRuntime, SolverParams, Vec3 } from '../scene/types.ts';
import { packPose } from '../gpu/layout.ts';
import * as v3 from '../math/vec.ts';
import type { BuiltFigure, BuiltVariant } from './merge.ts';
import { INFO_STRIDE, layoutFrame, POSE_STRIDE, STAT, type Block, type FromWorker, type LabCommand, type Pull, type ToWorker } from './protocol.ts';
import { LabSession } from './session.ts';
import type { MetricDef } from './types.ts';

/** Ticks computed ahead of the display. Hides uneven frame times and allows double speed; costs that much delay for the mouse. */
const DEPTH = 3;
const MAX_WORKERS = 4;

export interface LabClientOptions {
  /** 'inline' runs the solvers synchronously on the calling thread, through the same messages. Default: 'worker'. */
  mode?: 'worker' | 'inline';
  /** Default: one per variant, limited by the number of processor cores. */
  workers?: number;
}

/** One end of the connection to a session, in a worker or not. */
interface Port {
  post(message: ToWorker, transfer: ArrayBuffer[]): void;
  close(): void;
}
type Connect = (receive: (message: FromWorker) => void) => Port;

const connectWorker: Connect = (receive) => {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'lab solvers' });
  worker.onmessage = (e: MessageEvent<FromWorker>) => receive(e.data);
  worker.onerror = (e) => receive({ type: 'error', message: e.message || 'The solver worker could not be started.' });
  worker.onmessageerror = () => receive({ type: 'error', message: 'A message from the solver worker could not be read.' });
  return { post: (message, transfer) => worker.postMessage(message, transfer), close: () => worker.terminate() };
};

/** Copies and transfers like a real worker, so that whatever would not survive the trip fails here too. */
const connectInline: Connect = (receive) => {
  const session = new LabSession((message, transfer = []) => receive(structuredClone(message, { transfer })));
  return { post: (message, transfer) => session.handle(structuredClone(message, { transfer })), close: () => {} };
};

interface Link {
  readonly port: Port;
  /** Variants this worker computes. */
  readonly variants: readonly number[];
  readonly blocks: readonly Block[];
  readonly free: ArrayBuffer[];
  /** Finished ticks, oldest first. */
  readonly ready: ArrayBuffer[];
}

type StatName = Exclude<keyof typeof STAT, 'COUNT' | 'diverged'>;
const STAT_NAMES = (Object.keys(STAT) as (keyof typeof STAT)[]).filter((k): k is StatName => k !== 'COUNT' && k !== 'diverged');

/** Latest numbers of one variant, in the units given at STAT. `ms` is smoothed. */
export type VariantState = Record<StatName, number> & {
  diverged: boolean;
  /** In the order of LabClient.metrics. NaN before the first tick and once the solver has diverged. */
  metrics: Float64Array;
};

const blankStats = (): Record<StatName, number> => Object.fromEntries(STAT_NAMES.map((k) => [k, 0])) as Record<StatName, number>;

/** Assigns variants to workers so that the slowest worker has as little to do as possible. */
export function shareOut(costs: readonly number[], workers: number): number[][] {
  const shares = Array.from({ length: Math.max(1, Math.min(workers, costs.length)) }, () => ({ load: 0, variants: [] as number[] }));
  for (const i of costs.map((_, k) => k).sort((a, b) => costs[b]! - costs[a]!)) {
    const least = shares.reduce((a, b) => (b.load < a.load ? b : a));
    least.load += costs[i]!;
    least.variants.push(i);
  }
  return shares.map((s) => s.variants.sort((a, b) => a - b));
}

const costOf = ({ scene, params }: BuiltVariant): number => (scene.bodies.length + scene.joints.length + scene.springs.length) * params.substeps * (params.iterations + 2);

export class LabClient {
  /** World poses and display values of all bodies at the latest tick, laid out as the GPU wants them. */
  readonly poses: Float32Array<ArrayBuffer>;
  readonly info: Float32Array<ArrayBuffer>;
  /** Per variant: a bit per joint, then a bit per spring. */
  readonly broken: readonly Uint32Array[];
  readonly state: readonly VariantState[];
  /** Ticks shown since the start or the latest reset. */
  tick = 0;
  /** Why the solvers stopped for good, or null. */
  failure: string | null = null;
  /** Called once when that happens. */
  onFailure: ((message: string) => void) | null = null;

  private readonly links: Link[] = [];
  private epoch = 0;
  /** Ticks ordered since the start or the latest reset. */
  private ordered = 0;
  private commands: LabCommand[] = [];
  private loading: { left: number; done(): void; fail(e: Error): void } | null = null;
  private waiting: (() => void)[] = [];

  private constructor(readonly figure: BuiltFigure, readonly metrics: readonly MetricDef[]) {
    const bodies = figure.scene.bodies.length;
    this.poses = new Float32Array(bodies * POSE_STRIDE);
    this.info = new Float32Array(bodies * INFO_STRIDE);
    this.broken = figure.variants.map((v) => new Uint32Array(Math.ceil((v.joints.count + v.springs.count) / 32)));
    this.state = figure.variants.map(() => ({ ...blankStats(), diverged: false, metrics: new Float64Array(metrics.length) }));
    this.rewind();
  }

  /** Starts the solvers. Rejects if a figure's definition is wrong or the worker cannot run. */
  static async open(figure: BuiltFigure, metrics: readonly MetricDef[], options: LabClientOptions = {}): Promise<LabClient> {
    const client = new LabClient(figure, metrics);
    const inline = options.mode === 'inline';
    const cores = inline ? 1 : Math.max(1, (navigator.hardwareConcurrency || 4) - 1);
    const shares = shareOut(figure.variants.map(costOf), inline ? 1 : (options.workers ?? Math.min(cores, MAX_WORKERS)));
    try {
      await new Promise<void>((done, fail) => {
        client.loading = { left: shares.length, done, fail };
        for (const variants of shares) client.connect(inline ? connectInline : connectWorker, variants);
      });
    } catch (e) {
      client.dispose();
      throw e;
    }
    client.order();
    return client;
  }

  /** Takes the next finished tick into `poses`, `info`, `broken` and `state`. False if the solvers are not done with it. */
  advance(): boolean {
    if (this.links.length === 0 || this.links.some((l) => l.ready.length === 0)) return false;
    for (const link of this.links) {
      const frame = link.ready.shift()!;
      this.take(link, frame);
      link.free.push(frame);
    }
    this.tick++;
    this.order();
    return true;
  }

  /** Resolves when `advance` will succeed, or the solvers have failed. */
  async nextTick(): Promise<void> {
    while (!this.failure && this.links.some((l) => l.ready.length === 0)) await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  /** Simulated seconds the solvers manage per second of real time, with a little to spare. Infinity until measured. */
  get maxSpeed(): number {
    let slowest = 0;
    for (const l of this.links) slowest = Math.max(slowest, l.variants.reduce((ms, v) => ms + (this.state[v]!.diverged ? 0 : this.state[v]!.ms), 0));
    return slowest > 0 ? (this.figure.variants[0]!.params.dt * 1000) / (1.15 * slowest) : Infinity;
  }

  /** One patch per variant. Takes effect after the ticks already ordered, and stays in effect after a reset. */
  setParams(patches: readonly Partial<SolverParams>[]): void {
    this.figure.variants.forEach((v, i) => Object.assign(v.params, patches[i]));
    for (const l of this.links) l.port.post({ type: 'params', patches: l.variants.map((v) => patches[v]!) }, []);
  }

  setBodyVelocity(variant: number, body: number, linVel: Vec3, angVel?: Vec3): void {
    this.commands.push({ variant, body, linVel, ...(angVel ? { angVel } : {}) });
  }

  /** Replaces all pulls. Bodies and targets are in the variants' own terms; `variant` counts over the figure. */
  pull(pulls: readonly Pull[]): void {
    for (const l of this.links) {
      l.port.post({ type: 'pull', pulls: pulls.flatMap((p) => { const variant = l.variants.indexOf(p.variant); return variant < 0 ? [] : [{ ...p, variant }]; }) }, []);
    }
  }

  reset(): void {
    this.epoch++;
    this.commands = [];
    for (const l of this.links) {
      l.port.post({ type: 'reset' }, []);
      l.free.push(...l.ready.splice(0));
    }
    this.rewind();
    this.order();
  }

  dispose(): void {
    for (const l of this.links) l.port.close();
    this.links.length = 0;
    this.wake();
  }

  // ----------------------------------------------------------------------------------------------------------------- internal

  private connect(connect: Connect, variants: readonly number[]): void {
    const chosen = variants.map((i) => this.figure.variants[i]!);
    const { blocks, words } = layoutFrame(chosen.map((v) => v.scene), this.metrics.length);
    const free: ArrayBuffer[] = [], ready: ArrayBuffer[] = [];
    const port = connect((message) => this.receive({ free, ready }, message));
    this.links.push({ port, variants, blocks, free, ready });
    for (let i = 0; i < DEPTH; i++) free.push(new ArrayBuffer(4 * words));
    port.post({
      type: 'load', metrics: [...this.metrics],
      variants: chosen.map((v, i) => {
        const { update: _, ...scene } = v.scene;
        return { scene, marks: v.marks, method: v.def.method, params: v.params, stiffnessUnit: this.figure.def.stiffnessUnit, offset: v.def.offset, index: variants[i]! };
      }),
    }, []);
  }

  private receive(link: Pick<Link, 'free' | 'ready'>, message: FromWorker): void {
    switch (message.type) {
      case 'ready':
        if (this.loading && --this.loading.left === 0) { this.loading.done(); this.loading = null; }
        return;
      case 'frame':
        // Frames of a run that has been reset are only good for their memory.
        if (message.epoch !== this.epoch) {
          link.free.push(message.frame);
          this.order();
          return;
        }
        link.ready.push(message.frame);
        this.wake();
        return;
      case 'error':
        if (this.loading) { this.loading.fail(new Error(message.message)); this.loading = null; }
        if (this.failure !== null) return;
        this.failure = message.message;
        this.onFailure?.(message.message);
        this.wake();
    }
  }

  private wake(): void {
    for (const resolve of this.waiting.splice(0)) resolve();
  }

  /** Orders ticks for as long as every worker has a buffer to write one into. */
  private order(): void {
    while (this.failure === null && this.links.length > 0 && this.links.every((l) => l.free.length > 0)) {
      this.runScripts();
      const commands = this.commands;
      this.commands = [];
      this.ordered++;
      // The buffers leave their lists before anything is posted: an inline session answers before `post` returns.
      const frames = this.links.map((l) => l.free.pop()!);
      this.links.forEach((l, i) => {
        const mine = commands.flatMap((c) => { const variant = l.variants.indexOf(c.variant); return variant < 0 ? [] : [{ ...c, variant }]; });
        l.port.post({ type: 'step', epoch: this.epoch, frame: frames[i]!, commands: mine }, [frames[i]!]);
      });
    }
  }

  /** Scripts run here, for the tick about to be ordered, because functions cannot be sent to a worker. */
  private runScripts(): void {
    this.figure.variants.forEach((v, variant) => {
      if (!v.scene.update) return;
      const missing = (what: string) => (): never => { throw new Error(`${this.figure.def.id}: a script in the Lab cannot ${what}.`); };
      const runtime: SceneRuntime = {
        time: this.ordered * v.params.dt, tick: this.ordered, input: { x: 0, y: 0, action: false },
        setBodyVelocity: (body, linVel, angVel) => this.setBodyVelocity(variant, body, linVel, angVel),
        setMotorSpeed: missing('drive motors'),
        field: missing('apply fields'),
        setWind: missing('change the wind'),
        spawn: missing('add bodies'),
      };
      v.scene.update(runtime);
    });
  }

  private rewind(): void {
    this.tick = this.ordered = 0;
    this.figure.variants.forEach((v, i) => {
      v.scene.bodies.forEach((b, k) => {
        packPose(this.poses, (v.bodies.start + k) * POSE_STRIDE, v3.add(b.pos, v.def.offset), b.rot);
        this.info.set([b.motion === 'static' ? 0 : v3.length(b.linVel), 0, b.motion === 'dynamic' ? i : -1, 0], (v.bodies.start + k) * INFO_STRIDE);
      });
      this.broken[i]!.fill(0);
      const s = this.state[i]!, { ms } = s;
      Object.assign(s, blankStats(), { ms, diverged: false });
      s.metrics.fill(NaN);
    });
  }

  private take(link: Link, frame: ArrayBuffer): void {
    const f = new Float32Array(frame), u = new Uint32Array(frame);
    link.variants.forEach((index, i) => {
      const v = this.figure.variants[index]!, b = link.blocks[i]!, s = this.state[index]!;
      const before = s.ms, now = f[b.stats + STAT.ms]!;
      for (const name of STAT_NAMES) s[name] = f[b.stats + STAT[name]]!;
      s.ms = before === 0 ? now : before + 0.08 * (now - before);
      s.diverged = f[b.stats + STAT.diverged] !== 0;
      for (let m = 0; m < s.metrics.length; m++) s.metrics[m] = f[b.metrics + m]!;
      this.poses.set(f.subarray(b.poses, b.info), v.bodies.start * POSE_STRIDE);
      this.info.set(f.subarray(b.info, b.broken), v.bodies.start * INFO_STRIDE);
      this.broken[index]!.set(u.subarray(b.broken, b.end));
    });
  }
}
