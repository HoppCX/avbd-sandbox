// Turns the irregular beat of the display into a regular one for the simulation.

/** A frame never simulates more than this. A machine that cannot keep up runs in slow motion instead of falling behind for good. */
const MAX_TICKS = 2;
/** Frames the GPU may be behind. More would only add delay between the hand and the picture. */
const MAX_IN_FLIGHT = 2;

export interface LoopHost {
  /** Seconds of simulated time per tick. */
  tickLength(): number;
  /** Simulated seconds per real second; 0 while paused. Asked once per frame, `dt` real seconds after the last one. */
  rate(dt: number): number;
  tick(): void;
  /** `alpha` in 0..1 lies between the last two ticks; `dt` is real time. Returns false if the picture was up to date and the GPU got nothing to do. */
  draw(alpha: number, dt: number): boolean;
  /** Resolves when the GPU has finished everything submitted so far. */
  idle(): Promise<unknown>;
  /** Has the browser look right now whether the GPU has finished anything. */
  poll(): void;
}

/**
 * How many ticks to run after `dt` real seconds, and what is left over. One tick too many is owed until the next frame, because frames can
 * come in pairs; more than that is dropped, and `lost` is the share. Exported for the tests.
 */
export function advance(debt: number, dt: number, rate: number, length: number, most = MAX_TICKS): { ticks: number; debt: number; lost: number } {
  // A paused world may have a whole tick on show. It must not take that for a debt.
  if (rate === 0) return { ticks: 0, debt, lost: 0 };
  const total = debt + dt * rate;
  // Tolerates the rounding of 1/60 s frames against 1/60 s ticks, which would otherwise alternate between 0 and 2 ticks.
  const due = Math.floor(total / length + 1e-3);
  if (due <= most + 1) return { ticks: Math.min(due, most), debt: Math.max(0, total - Math.min(due, most) * length), lost: 0 };
  return { ticks: most, debt: 0, lost: (due - most) / due };
}

/** Average share of lost time at which the pace changes, and the weight of the latest frame in it: a single hitch is not enough. */
const STRAINED = 0.15;
const WEIGHT = 0.1;
/** Frames in a row without waiting for the GPU before two ticks get another chance. Doubles every time that fails. */
const RELAXED = 60;
const RELAXED_MAX = 1920;

/**
 * How many ticks a frame may run. Two let a 30 Hz display, or double speed, keep up. Where the GPU falls behind even so, the second tick
 * buys little time and costs almost half the frames, so there it is one.
 */
export class Pace {
  most = MAX_TICKS;
  private strain = 0;
  private calm = 0;
  private patience = RELAXED;

  /** After every frame. `waited`: display refreshes were skipped because the GPU was behind. */
  after(lost: number, waited: boolean): void {
    this.strain += ((waited ? lost : 0) - this.strain) * WEIGHT;
    this.calm = waited ? 0 : this.calm + 1;
    if (this.most === MAX_TICKS && this.strain > STRAINED) this.most = 1;
    else if (this.most === 1 && this.calm >= this.patience) {
      this.most = MAX_TICKS;
      this.strain = 0;
      this.patience = Math.min(RELAXED_MAX, this.patience * 2);
    }
  }

  reset(): void {
    this.most = MAX_TICKS;
    this.strain = 0;
    this.calm = 0;
    this.patience = RELAXED;
  }
}

export class Loop {
  private handle = 0;
  private last = 0;
  private debt = 0;
  private inFlight = 0;
  private waited = false;
  private readonly pace = new Pace();

  constructor(private readonly host: LoopHost) {}

  start(): void {
    if (this.handle) return;
    this.last = performance.now();
    this.handle = requestAnimationFrame(this.frame);
  }

  stop(): void {
    cancelAnimationFrame(this.handle);
    this.handle = 0;
  }

  /** Forgets time owed, after a new scene or ticks run by hand. `phase`: the share of the latest tick that the picture shows from now on. */
  rebase(phase = 1): void {
    this.debt = phase * this.host.tickLength();
    this.pace.reset();
  }

  /** The share of the latest tick that is on show. */
  get phase(): number { return Math.min(1, this.debt / this.host.tickLength()); }

  private readonly frame = (now: number): void => {
    this.handle = requestAnimationFrame(this.frame);
    if (this.inFlight >= MAX_IN_FLIGHT) {
      this.waited = true;
      // Firefox tells that work is done only on the next submit or ten times a second (bugzilla.mozilla.org/show_bug.cgi?id=1870699).
      this.host.poll();
      return;
    }
    // Browsers stop animation frames in hidden tabs; the first one back must not try to catch up.
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    const rate = this.host.rate(dt);
    const length = this.host.tickLength();
    const { ticks, debt, lost } = advance(this.debt, dt, rate, length, this.pace.most);
    this.debt = debt;
    this.pace.after(lost, this.waited);
    this.waited = false;
    for (let i = 0; i < ticks; i++) this.host.tick();
    const drew = this.host.draw(this.phase, dt);
    if (!drew && ticks === 0) return;
    this.inFlight++;
    const done = (): void => void this.inFlight--;
    this.host.idle().then(done, done);
  };
}
