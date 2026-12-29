import { describe, expect, test } from 'vitest';
import { Display } from '../../src/app/display.ts';
import { Governor, steps } from '../../src/app/governor.ts';
import type { Quality } from '../../src/render/types.ts';

interface Machine {
  hertz: number;
  /** Milliseconds per picture at full quality, and per tick of 1/60 s. */
  picture: number;
  tick: number;
  timestamps?: boolean;
  /** Slows its clock when it has little to do, as real cards do: the times it reports then grow. */
  lazy?: boolean;
  /** Share of a picture's time that depends on neither pixels nor samples, unlike what the governor assumes. */
  fixed?: number;
}

/** A display, a graphics card with a queue, and the rules of loop.ts for when a picture is drawn. */
class Rig {
  readonly governor = new Governor();
  readonly display = new Display();
  readonly pictures: { at: number; refreshes: number; quality: Readonly<Quality>; every: number }[] = [];
  now = 1000;
  private free = 0;
  private readonly queue: number[] = [];
  private debt = 0;
  private refreshes = 0;
  private waited = false;
  private lastPicture = 1000;
  private clock = 1;
  private work = 0;
  private busy: number | null = null;
  private seed = 1;

  constructor(readonly machine: Machine) {}

  run(seconds: number, hitches: readonly number[] = []): this {
    const { hertz } = this.machine, end = this.now + seconds * 1000, start = this.now;
    const missed = new Set(hitches.map((s) => Math.round((s * 1000 * hertz) / 1000)));
    for (let n = 0; this.now < end; n++) {
      this.now += 1000 / hertz;
      // The main thread stalls for a tenth of a second.
      if (missed.has(n)) this.now += (Math.round(0.1 * hertz) * 1000) / hertz;
      this.frame();
      if (n % Math.round(hertz / 10) === 0) this.shift();
    }
    expect(this.now).toBeGreaterThan(start);
    return this;
  }

  /** The share of late pictures and the changes of quality or rhythm in the last seconds. */
  last(seconds: number): { late: number; changes: number; rate: number; quality: Readonly<Quality>; every: number } {
    const recent = this.pictures.filter((p) => p.at > this.now - seconds * 1000);
    let changes = 0;
    recent.forEach((p, i) => { if (i > 0 && (p.quality !== recent[i - 1]!.quality || p.every !== recent[i - 1]!.every)) changes++; });
    const { quality, every } = this.governor;
    return { late: recent.filter((p) => p.refreshes > p.every).length / recent.length, changes, rate: recent.length / seconds, quality, every };
  }

  private frame(): void {
    const { governor, machine } = this;
    while (this.queue.length > 0 && this.queue[0]! <= this.now) this.queue.shift();
    this.refreshes += this.display.refresh(Math.round(this.now), this.waited || this.queue.length >= 2);
    if (this.queue.length >= 2) { this.waited = true; return; }
    if (this.refreshes < governor.every) return;
    const { waited, refreshes } = this, { quality } = governor;
    this.waited = false;
    this.refreshes = 0;
    this.debt += this.now - this.lastPicture;
    this.lastPicture = this.now;
    const ticks = Math.min(2, Math.floor((this.debt * 60) / 1000 + 1e-3));
    this.debt = ticks < 2 ? this.debt - (ticks * 1000) / 60 : 0;
    this.pictures.push({ at: this.now, refreshes, quality, every: governor.every });
    const { fixed = 0.1 } = machine;
    const drawing = (machine.picture * this.noise() * (fixed + (1 - fixed) * quality.scale ** 2 * (0.6 + 0.25 * quality.shadows + 0.15 * quality.occlusion))) / this.clock;
    const tick = (machine.tick * this.noise()) / this.clock;
    const work = drawing + ticks * tick;
    const alone = this.queue.length === 0;
    this.free = Math.max(this.free, this.now) + work;
    this.queue.push(this.free);
    this.work += work * this.clock;
    if (alone) this.busy = work + 0.5;
    const timed = machine.timestamps !== false;
    governor.after(this.display.period, { refreshes, waited, ticks, drawing: timed ? drawing : null, tick: timed ? tick : null, busy: this.busy });
  }

  private shift(): void {
    if (this.machine.lazy) this.clock = Math.min(1, Math.max(0.25, this.work / 100 / 0.75));
    this.work = 0;
  }

  private noise(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return 0.94 + (0.12 * this.seed) / 2 ** 32;
  }
}

test('the period of a display is found in rounded and late timestamps', () => {
  for (const hertz of [60, 75, 90, 120, 144, 165, 240]) {
    const display = new Display();
    let t = 0;
    for (let i = 0; i < 200; i++) {
      t += (i % 9 === 4 ? 2 : 1) * (1000 / hertz);
      display.refresh(Math.round(t), i % 9 === 4);
    }
    expect(display.period / (1000 / hertz)).toBeCloseTo(1, 1);
  }
});

test('a slow machine is not mistaken for a slow display, a new display is', () => {
  const display = new Display();
  let t = 0;
  const run = (hertz: number, frames: number, loaded: boolean): void => { for (let i = 0; i < frames; i++) display.refresh((t += 1000 / hertz), loaded); };
  run(120, 100, false);
  run(40, 400, true);
  expect(1000 / display.period).toBeCloseTo(120, 0);
  run(60, 300, false);
  expect(1000 / display.period).toBeCloseTo(60, 0);
  run(144, 100, false);
  expect(1000 / display.period).toBeCloseTo(144, 0);
});

test('smoothed intervals are even and lose no time', () => {
  const display = new Display();
  let t = 0, sum = 0, last = 0, most = 0, least = Infinity;
  for (let i = 1; i <= 1200; i++) {
    t = Math.round((i * 1000) / 144); // rounded to a millisecond
    display.refresh(t, false);
    const dt = display.smooth(t - last);
    last = t;
    sum += dt;
    if (i > 200) { most = Math.max(most, dt); least = Math.min(least, dt); }
  }
  expect(Math.abs(sum - t)).toBeLessThan(8);
  expect(most - least).toBeLessThan(0.3);
  expect(display.smooth(80)).toBe(80); // a real gap is not hidden
});

test('there is a way down to 60 Hz on every display', () => {
  const ways = (hertz: number): number[] => [...new Set(steps(1000 / hertz).map((s) => s.every))];
  expect(ways(60)).toEqual([1]);
  expect(ways(75)).toEqual([1]);
  expect(ways(120)).toEqual([1, 2]);
  expect(ways(144)).toEqual([1, 2]);
  expect(ways(240)).toEqual([1, 2, 3, 4]);
  expect(ways(30)).toEqual([1]);
});

describe.each([[true, true], [true, false], [false, true], [false, false]])('timestamps %s, slowing clock %s', (timestamps, lazy) => {
  const rig = (hertz: number, picture: number, tick: number, more: Partial<Machine> = {}): Rig => new Rig({ hertz, picture, tick, timestamps, lazy, ...more });

  test.each([60, 120, 144, 240])('a big card at %i Hz keeps everything', (hertz) => {
    const r = rig(hertz, 1.5, 1).run(20).last(19);
    expect(r.changes).toBe(0);
    expect(r.quality.scale).toBe(1);
    expect(r.rate).toBeGreaterThan(0.98 * hertz);
  });

  test.each([[60, 25, 3], [120, 22, 3], [144, 20, 2], [240, 24, 2], [60, 40, 2]])('integrated graphics at %i Hz with %i ms pictures and %i ms ticks become smooth and stay so', (hertz, picture, tick) => {
    const r = rig(hertz, picture, tick);
    const first = r.run(6).last(2);
    expect(first.rate).toBeGreaterThan(55);
    const later = r.run(54).last(50);
    expect(later.rate).toBeGreaterThan(55);
    expect(later.late).toBeLessThan(0.05);
    expect(later.changes).toBeLessThan(12);
    // As many pixels as there is time for, and not a tenth of them.
    expect(later.quality.scale).toBeLessThan(1);
    const spent = (picture * (0.1 + 0.9 * later.quality.scale ** 2 * 0.8) + tick) / 16.7;
    expect(spent).toBeGreaterThan(0.45);
  });

  test('a card that nearly makes 120 Hz gives up some samples for it', () => {
    const r = rig(120, 8.5, 1).run(40).last(20);
    expect(r.every).toBe(1);
    expect(r.quality.scale).toBeGreaterThanOrEqual(0.85);
    expect(r.rate).toBeGreaterThan(112);
  });

  test('half the refreshes in full rather than all of them in parts', () => {
    const r = rig(120, 12, 1).run(60).last(20);
    expect(r.rate).toBeGreaterThan(58);
    expect(r.rate < 70 || r.rate > 112).toBe(true);
    expect(r.quality.scale).toBeGreaterThanOrEqual(0.78);
  });

  test('quality returns when the scene gets lighter', () => {
    const r = rig(60, 9, 12);
    expect(r.run(15).last(5).quality.shadows).toBe(0.5);
    r.machine.tick = 1;
    r.governor.rebase();
    expect(r.run(timestamps ? 25 : 60).last(1).quality).toMatchObject({ scale: 1, shadows: 1 });
  });

  test('a single hitch changes nothing', () => {
    const r = rig(60, 6, 2).run(20, [5, 10, 15]).last(19);
    expect(r.changes).toBe(0);
  });
});

test('a simulation that is too much by itself does not cost the whole picture', () => {
  const r = new Rig({ hertz: 60, picture: 5, tick: 40 }).run(20).last(5);
  expect(r.quality.scale).toBeGreaterThanOrEqual(0.85);
});

test('a model of the costs that is wrong is corrected by what happens', () => {
  // Most of this picture's time goes into triangles, so that fewer pixels help less than expected.
  const r = new Rig({ hertz: 60, picture: 22, tick: 1, fixed: 0.45 }).run(60).last(30);
  expect(r.late).toBeLessThan(0.05);
  expect(r.changes).toBeLessThan(6);
});

test('what was set by hand stays', () => {
  const r = new Rig({ hertz: 60, picture: 30, tick: 3 });
  r.governor.pin('scale');
  const { quality } = r.run(20).last(1);
  expect(quality.scale).toBe(1);
  expect(quality.shadows).toBe(0.5);
  const off = new Rig({ hertz: 60, picture: 30, tick: 3 });
  off.governor.enabled = false;
  expect(off.run(10).last(10).changes).toBe(0);
});
