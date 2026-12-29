// Turns the irregular beat of the display into a regular one for the simulation.
import { Display } from './display.ts';
import { Governor } from './governor.ts';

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
  /** Latest GPU times of a picture and of a tick in milliseconds, null where they cannot be measured. */
  measured(): { drawing: number | null; tick: number | null };
}

/**
 * How many ticks to run when the picture moves on by `step` simulated seconds, and how far behind the start of the latest tick it then is. That
 * lies in (0, length]: a tick runs only once the picture has used up the one before, so at 60 Hz every picture shows the state that has just been
 * computed and not the one before it. One tick too many is owed until the next frame, because frames can come in pairs; more than that is dropped,
 * and `lost` is the share. Exported for the tests.
 */
export function advance(debt: number, step: number, length: number, most = MAX_TICKS): { ticks: number; debt: number; lost: number } {
  // A paused world may have a whole tick on show. It must not take that for a debt.
  if (step === 0) return { ticks: 0, debt, lost: 0 };
  const total = debt + step;
  // Tolerates the rounding of 1/60 s frames against 1/60 s ticks, which would otherwise alternate between 0 and 2 ticks.
  const due = Math.max(0, Math.ceil(total / length - 1e-3) - 1);
  if (due <= most + 1) return { ticks: Math.min(due, most), debt: total - Math.min(due, most) * length, lost: 0 };
  return { ticks: most, debt: length, lost: (due - most) / due };
}

/** Displays that miss a simple ratio to the simulation by less than this share, such as 59.94 Hz, are treated as if they had it. */
const NEARLY = 0.012;
const MOST_PER_TICK = 8;

/**
 * Simulated seconds per refresh, set right if a tick takes a whole number of refreshes or the other way round. Every tick is then shown at the
 * same moments, instead of a little later each time until one is skipped. Null for all other displays.
 */
export function locked(perRefresh: number, length: number): number | null {
  for (let n = 1; n <= MOST_PER_TICK; n++) if (Math.abs((perRefresh * n) / length - 1) < NEARLY) return length / n;
  return Math.abs(perRefresh / (MAX_TICKS * length) - 1) < NEARLY ? MAX_TICKS * length : null;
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

/** Weight of the latest picture in the rate, and pictures before there is one to speak of. */
const RATE_WEIGHT = 0.08;
const RATE_AFTER = 5;

export class Loop {
  private handle = 0;
  private last = 0;
  private debt = 0;
  private inFlight = 0;
  private waited = false;
  /** Refreshes since the latest picture. */
  private refreshes = 0;
  /** Time from the latest submit into an idle queue to its completion. */
  private busy: number | null = null;
  private interval = 0;
  private pictures = 0;
  private readonly display = new Display();
  private readonly pace = new Pace();

  constructor(private readonly host: LoopHost, private readonly governor: Governor = new Governor()) {}

  /** Pictures per second, 0 until there have been a few. */
  get rate(): number { return this.pictures < RATE_AFTER ? 0 : 1000 / this.interval; }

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
    this.pictures = 0;
    this.pace.reset();
    this.governor.rebase();
  }

  /** Simulated time to move on by, and the debt to start from. */
  private stride(dt: number, rate: number, length: number): { step: number; from: number } {
    const refresh = this.display.period / 1000, count = Math.round(dt / refresh);
    const even = locked(refresh * rate, length);
    if (even === null || count < 1 || Math.abs(dt / refresh - count) > 0.3) return { step: dt * rate, from: this.debt };
    return { step: count * even, from: Math.max(1, Math.round(this.debt / even)) * even };
  }

  /** The share of the latest tick that is on show. */
  get phase(): number { return Math.min(1, this.debt / this.host.tickLength()); }

  private readonly frame = (now: number): void => {
    this.handle = requestAnimationFrame(this.frame);
    this.refreshes += this.display.refresh(now, this.waited || this.inFlight >= MAX_IN_FLIGHT);
    if (this.inFlight >= MAX_IN_FLIGHT) {
      this.waited = true;
      // Firefox tells that work is done only on the next submit or ten times a second (bugzilla.mozilla.org/show_bug.cgi?id=1870699).
      this.host.poll();
      return;
    }
    if (this.refreshes < this.governor.every) return;
    const { waited, refreshes } = this;
    this.waited = false;
    this.refreshes = 0;
    const interval = Math.max(0, now - this.last);
    this.last = now;
    // Browsers stop animation frames in hidden tabs; the first one back must not try to catch up.
    const dt = Math.min(0.1, this.display.smooth(interval) / 1000);
    const rate = this.host.rate(dt);
    const length = this.host.tickLength();
    const { step, from } = this.stride(dt, rate, length);
    const { ticks, debt, lost } = advance(from, step, length, this.pace.most);
    this.debt = debt;
    this.pace.after(lost, waited);
    for (let i = 0; i < ticks; i++) this.host.tick();
    const drew = this.host.draw(this.phase, dt);
    if (interval < 1000) this.interval = this.pictures++ === 0 ? interval : this.interval + (interval - this.interval) * RATE_WEIGHT;
    if (!drew && ticks === 0) return;
    const { drawing, tick } = this.host.measured();
    if (drew) this.governor.after(this.display.period, { refreshes, waited, ticks, drawing, tick, busy: this.busy });
    const alone = this.inFlight++ === 0, start = performance.now();
    const done = (): void => {
      this.inFlight--;
      if (alone) this.busy = performance.now() - start;
    };
    this.host.idle().then(done, done);
  };
}
