// Compiling is what a visitor waits for, so the order matters: what the next picture or tick needs comes first, the rest one at a time in the
// background, and whoever needs one of those sooner moves it to the front.

/**
 * Pipelines compiled at the same time. Chrome has a thread for each processor core; one is left for the page. Firefox compiles in the thread that
 * also presents the frames (bugzilla.mozilla.org/show_bug.cgi?id=2083376), so there it is one at a time, with a frame in between.
 */
const SERIAL = navigator.userAgent.includes('Firefox/');
const LANES = SERIAL ? 1 : Math.min(8, Math.max(2, (navigator.hardwareConcurrency || 4) - 1));
/**
 * The page hears that a pipeline is there between two frames. Where a frame takes long, lanes stand idle until then, and the more there are on their
 * way the better. That is so once one has taken this many milliseconds.
 */
const SLOW = 400;
const LANES_SLOW = SERIAL ? 1 : 24;

type Pipeline = GPUComputePipeline | GPURenderPipeline;

/** A pipeline that may still be on its way. */
export class Pending<T extends Pipeline = Pipeline> {
  /** Resolves when it is there. Does not hurry it; see now(). */
  readonly ready: Promise<void>;
  private made: T | null = null;
  private settle!: { resolve(): void; reject(reason: unknown): void };
  private started = false;

  /** `rank`: lower ones come first in the background. */
  constructor(readonly label: string, readonly rank: number, private readonly queue: CompileQueue, private readonly make: () => Promise<T>) {
    this.ready = new Promise((resolve, reject) => { this.settle = { resolve, reject }; });
    // Whoever waits for it hears of a failure. Nobody has to.
    this.ready.catch(() => {});
  }

  get compiled(): boolean { return this.made !== null; }

  /** The pipeline itself. Only for those who have made sure that it is there. */
  get pipeline(): T {
    if (!this.made) throw new Error(`The pipeline "${this.label}" is used before it is compiled.`);
    return this.made;
  }

  /** Needed as soon as possible: goes ahead of everything in the background, behind what was urgent before. */
  now(): Promise<void> {
    if (!this.started) this.queue.hurry(this);
    return this.ready;
  }

  /** For the queue. */
  async run(): Promise<void> {
    this.started = true;
    try {
      this.made = await this.make();
      this.settle.resolve();
    } catch (reason) {
      console.error(reason);
      this.settle.reject(reason);
    }
  }
}

export class CompileQueue {
  private readonly urgent: Pending[] = [];
  private readonly background: Pending[] = [];
  private running = 0;
  private lanes = LANES;
  private scheduled = false;
  private held = 0;

  add<T extends Pipeline>(label: string, make: () => Promise<T>, rank = 1): Pending<T> {
    const pending = new Pending(label, rank, this, make);
    const at = this.background.findIndex((p) => p.rank > rank);
    this.background.splice(at < 0 ? this.background.length : at, 0, pending as Pending);
    this.schedule();
    return pending;
  }

  hurry(pending: Pending): void {
    const at = this.background.indexOf(pending);
    if (at < 0) return; // it is urgent already
    this.background.splice(at, 1);
    this.urgent.push(pending);
    this.fill();
  }

  /** Where compiling holds up the picture, nothing more is started until `moment` is over. */
  async keepClear(moment: Promise<unknown>): Promise<void> {
    if (!SERIAL) return;
    this.held++;
    await moment;
    this.held--;
    this.schedule();
  }

  /** Compiles everything that has been asked for so far and waits for it. */
  async all(): Promise<void> {
    await Promise.all([...this.background].map((p) => p.now()));
    while (this.urgent.length + this.running > 0) await new Promise((r) => setTimeout(r, 1));
  }

  private fill(): void {
    while (this.held === 0 && this.running < this.lanes) {
      // One at a time in the background, so that something urgent never waits for long and frames find room.
      const next = this.urgent.shift() ?? (this.running === 0 ? this.background.shift() : undefined);
      if (!next) return;
      this.running++;
      const start = performance.now();
      void next.run().then(() => (SERIAL ? nextFrame() : undefined)).then(() => {
        this.running--;
        if (performance.now() - start > SLOW) this.lanes = LANES_SLOW;
        this.fill();
      });
    }
  }

  /** The background waits its turn: whoever adds pipelines first gets to say which of them are urgent. */
  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => {
      this.scheduled = false;
      this.fill();
    }, 0);
  }
}

/** Hidden pages have no frames. */
const nextFrame = (): Promise<void> => new Promise((resolve) => {
  const timer = setTimeout(resolve, 50);
  requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
});

const queues = new WeakMap<GPUDevice, CompileQueue>();
export function compileQueue(device: GPUDevice): CompileQueue {
  let queue = queues.get(device);
  if (!queue) queues.set(device, (queue = new CompileQueue()));
  return queue;
}

/** Waits until every pipeline asked for so far is compiled. */
export const compiled = (device: GPUDevice): Promise<void> => compileQueue(device).all();

export const areCompiled = (list: readonly Pending[]): boolean => list.every((p) => p.compiled);
/** Moves all of them to the front and waits for them. */
export const compileNow = async (list: readonly Pending[]): Promise<void> => void (await Promise.all(list.map((p) => p.now())));

/** Turns WGSL errors into exceptions that quote the offending line. */
export async function explain(module: GPUShaderModule, label: string, code: string, failure: unknown): Promise<Error> {
  const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error');
  if (errors.length === 0) return failure instanceof Error ? failure : new Error(`${label}: ${String(failure)}`);
  const lines = code.split('\n');
  const text = errors.map((m) => `${label}:${m.lineNum}:${m.linePos} ${m.message}\n    ${lines[m.lineNum - 1]?.trim() ?? ''}`).join('\n');
  return new Error(`WGSL compilation failed\n${text}`, { cause: failure });
}
