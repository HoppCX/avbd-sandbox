// Turns the irregular beat of the display into a regular one for the simulation.

/** A frame never simulates more than this. A machine that cannot keep up runs in slow motion instead of falling behind for good. */
const MAX_TICKS = 2;
/** Frames the GPU may be behind. More would only add delay between the hand and the picture. */
const MAX_IN_FLIGHT = 2;

export interface LoopHost {
  /** Seconds of simulated time per tick. */
  tickLength(): number;
  /** Simulated seconds per real second; 0 while paused. */
  rate(): number;
  tick(): void;
  /** `alpha` in 0..1 lies between the last two ticks; `dt` is real time. */
  draw(alpha: number, dt: number): void;
  /** Resolves when the GPU has finished everything submitted so far. */
  idle(): Promise<unknown>;
}

/** How many ticks to run after `dt` real seconds, and what is left over. Excess time is dropped. Exported for the tests. */
export function advance(debt: number, dt: number, rate: number, length: number): { ticks: number; debt: number } {
  const total = debt + dt * rate;
  // Tolerates the rounding of 1/60 s frames against 1/60 s ticks, which would otherwise alternate between 0 and 2 ticks.
  const due = Math.floor(total / length + 1e-3);
  if (due <= MAX_TICKS) return { ticks: due, debt: Math.max(0, total - due * length) };
  return { ticks: MAX_TICKS, debt: 0 };
}

export class Loop {
  private handle = 0;
  private last = 0;
  private debt = 0;
  private inFlight = 0;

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

  /** Forgets time owed, after a pause or a new scene. */
  rebase(): void { this.debt = 0; }

  private readonly frame = (now: number): void => {
    this.handle = requestAnimationFrame(this.frame);
    if (this.inFlight >= MAX_IN_FLIGHT) return;
    // Browsers stop animation frames in hidden tabs; the first one back must not try to catch up.
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    const rate = this.host.rate();
    const length = this.host.tickLength();
    const { ticks, debt } = advance(this.debt, dt, rate, length);
    this.debt = debt;
    for (let i = 0; i < ticks; i++) this.host.tick();
    // While paused the picture stays on the latest state.
    this.host.draw(rate > 0 ? Math.min(1, debt / length) : 1, dt);
    this.inFlight++;
    const done = (): void => void this.inFlight--;
    this.host.idle().then(done, done);
  };
}
