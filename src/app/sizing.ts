// How many bodies a scene opens with, where the scene leaves that open: as many as the graphics card moves with ease.
import type { GpuContext } from '../gpu/device.ts';
import { isHere } from '../scene/late.ts';
import { pile } from '../scene/scenes/pile.ts';
import type { SceneDef, SceneOption, SolverParams } from '../scene/types.ts';
import { DEFAULT_PARAMS } from '../sim/defaults.ts';

/** GPU milliseconds that a tick may take. Contacts multiply when a pile collapses, and the picture needs its share of the 16. */
const BUDGET = 6;
/** Collision detection, colouring and the rest cost about as much as this many iterations. */
const FIXED_ITERATIONS = 5;
/** Sizes of the trial, the second only if the first was done within so many milliseconds. */
const TRIALS = [2000, 8000] as const;
const QUICK = 2;
const TRIAL_TICKS = 8;
/** Milliseconds after which one tick has said it all. */
const HOPELESS = 80;
/** What a running scene must have for its times to be believed: bodies, and milliseconds under which a card may be dozing. */
const TELLING_BODIES = 1500;
const AWAKE = 7;
const KEY = 'avbd-speed';

/** Work per body and tick, in iterations. */
export const effort = (p: Pick<SolverParams, 'substeps' | 'iterations'>): number => p.substeps * (p.iterations + FIXED_ITERATIONS);

/** Two significant digits: nobody needs 23,418 bodies. */
export const rounded = (n: number): number => {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1);
  return Math.floor(n / unit) * unit;
};

/** The option of a scene that may be chosen for the visitor. */
export const sizeOption = (def: SceneDef): SceneOption | undefined => def.options?.find((o) => o.auto !== undefined);

export class Sizer {
  /** Milliseconds per body and iteration, or null while nothing is known. */
  private unit: number | null = null;
  private gpu = '';
  private saved = 0;

  /** Remembers what an earlier visit has found on the same card. */
  attach(gpu: string): void {
    if (gpu === this.gpu) return;
    this.gpu = gpu;
    this.unit = null;
    try {
      const known = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { gpu?: string; unit?: number } | null;
      if (known?.gpu === gpu && typeof known.unit === 'number' && known.unit > 0) this.unit = known.unit;
    } catch { /* No storage, or not ours: it will be measured again. */ }
  }

  get known(): boolean { return this.unit !== null; }

  /**
   * Times a few ticks of a small pile of blocks that nobody sees. Takes a tenth of a second on a fast card and hardly more on a slow one, which gets
   * the smaller pile only. The pipelines must have been compiled already.
   */
  async measure(gpu: GpuContext): Promise<void> {
    const { GpuWorld } = await import('./engine.ts');
    for (const count of TRIALS) {
      const scene = pile.build({ count });
      const world = await GpuWorld.create(gpu, { ...scene, spawnHeadroom: 1 });
      try {
        let best = Infinity;
        for (let i = 0; i < TRIAL_TICKS; i++) {
          const start = performance.now();
          world.step();
          await gpu.device.queue.onSubmittedWorkDone();
          await new Promise((resolve) => { setTimeout(resolve); });
          // The first ticks colour from nothing and find the card asleep.
          const took = performance.now() - start;
          if (i >= TRIAL_TICKS / 2 || took > HOPELESS) best = Math.min(best, world.tickMs ?? took);
          if (took > HOPELESS) break;
        }
        this.unit = best / (scene.bodies.length * effort(world.params));
        if (best > QUICK) break;
      } finally {
        world.destroy();
      }
    }
    this.save();
  }

  /** Learns from a scene that is running anyway. */
  learn(bodies: number, params: Readonly<SolverParams>, tickMs: number): void {
    if (bodies < TELLING_BODIES || !(tickMs > 0)) return;
    const now = tickMs / (bodies * effort(params));
    if (this.unit === null) this.unit = now;
    else if (now < this.unit || tickMs > AWAKE) this.unit += (now - this.unit) * 0.05;
    if (Math.abs(Math.log(this.unit / this.saved)) > 0.2) this.save();
  }

  /** The value for `option` that suits the card, null when that is not known. `picture`: GPU milliseconds that a picture takes. `worlds`: how often the scene is solved. */
  choose(def: SceneDef, option: SceneOption, picture: number, worlds = 1): number | null {
    if (this.unit === null || option.auto === undefined || !isHere(def)) return null;
    // The smallest version tells how the solver is set and what is there besides the bodies that are counted.
    const least = def.build({ ...Object.fromEntries((def.options ?? []).map((o) => [o.id, o.value])), [option.id]: option.min });
    const others = Math.max(0, least.bodies.length - option.min);
    const budget = Math.min(BUDGET, Math.max(BUDGET / 2, 13 - picture));
    const n = budget / (worlds * this.unit * effort({ ...DEFAULT_PARAMS, ...least.params })) - others;
    return Math.min(option.auto, Math.max(option.min, rounded(Math.max(1, n))));
  }

  private save(): void {
    this.saved = this.unit ?? 0;
    try {
      localStorage.setItem(KEY, JSON.stringify({ gpu: this.gpu, unit: this.unit }));
    } catch { /* Then it is measured again next time. */ }
  }
}
