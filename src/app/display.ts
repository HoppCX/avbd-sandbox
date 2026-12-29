// What the display does: how often it refreshes, and how many refreshes have gone by.

/** Intervals looked at together: about a second at 60 Hz, a quarter of one at 240 Hz. */
const WINDOW = 64;
/** Refreshes between two estimates, and before the first. */
const FIRST = 8;
/** Seconds without load for which refreshes must have come slower before the display itself is believed to have changed. */
const SLOWER_AFTER = 2;

/**
 * Browsers call back once per refresh, late when they are busy, and with timestamps rounded to anything between 5 microseconds and a millisecond.
 * The period found here is the mean of the regular intervals, which no single timestamp shows.
 */
export class Display {
  /** Milliseconds between two refreshes. */
  period = 1000 / 60;
  private last = 0;
  private readonly recent: number[] = [];
  private slower = 0;
  private known = false;
  private count = 0;
  /** Time handed out by `smooth` beyond the real one, in milliseconds. */
  private ahead = 0;

  /** To be called in every animation frame. Returns the number of refreshes since the one before. `loaded`: the GPU has a lot to do. */
  refresh(now: number, loaded: boolean): number {
    const interval = now - this.last;
    this.last = now;
    // Hidden tabs get no frames, and the first one back says nothing.
    if (!(interval > 1) || interval > 250) return 1;
    this.recent.push(interval);
    if (this.recent.length > WINDOW) this.recent.shift();
    // Under load everything comes late, see below.
    this.slower = loaded ? 0 : this.slower + interval / 1000;
    if (++this.count % FIRST === 0) this.settle();
    return Math.max(1, Math.round(interval / this.period));
  }

  /** A real interval in milliseconds without the jitter of the timestamps: whole refreshes, and a trace of what is still owed. */
  smooth(interval: number): number {
    const whole = Math.max(1, Math.round(interval / this.period)) * this.period;
    if (Math.abs(interval - whole) > 0.3 * this.period + 1) {
      this.ahead = 0;
      return interval;
    }
    this.ahead += whole - interval;
    const back = Math.min(0.02 * whole, Math.max(-0.02 * whole, 0.1 * this.ahead));
    this.ahead -= back;
    return whole - back;
  }

  private settle(): void {
    const sorted = this.recent.toSorted((a, b) => a - b);
    // Late frames make long intervals and the frame after them a short one, so the regular ones are found a little below the middle.
    const typical = sorted[Math.floor(sorted.length * 0.3)]!;
    const regular = sorted.filter((x) => Math.abs(x - typical) < 0.12 * typical + 0.6);
    const period = regular.reduce((sum, x) => sum + x, 0) / regular.length;
    if (!this.known || period < 1.05 * this.period) {
      this.period = period;
      this.slower = 0;
      this.known ||= this.recent.length >= WINDOW / 2;
      return;
    }
    // Under load everything comes late. Only an idle machine tells that the window is on another display now, or that power is being saved.
    if (this.slower > SLOWER_AFTER) this.period = period;
  }
}
