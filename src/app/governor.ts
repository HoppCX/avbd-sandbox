// Keeps the picture smooth: decides how much work a frame may be, from how long the frames take.
import { FULL_QUALITY, type Quality } from '../render/types.ts';

/**
 * From everything to as little as is still worth looking at. The first steps cannot be seen in a still picture; from there on every step takes a
 * tenth of the pixels. `cost` is the GPU time of a picture relative to the first, by the count of samples and pixels; whatever it gets wrong ends
 * up in `Governor.overhead`.
 */
const LADDER: readonly Readonly<Quality>[] = [
  FULL_QUALITY,
  { scale: 1, shadows: 1, occlusion: 0.5, particles: 1 },
  { scale: 1, shadows: 0.5, occlusion: 0.5, particles: 0.8 },
  { scale: 0.92, shadows: 0.5, occlusion: 0.5, particles: 0.7 },
  { scale: 0.85, shadows: 0.5, occlusion: 0.5, particles: 0.6 },
  { scale: 0.78, shadows: 0.5, occlusion: 0.5, particles: 0.5 },
  { scale: 0.71, shadows: 0.5, occlusion: 0.5, particles: 0.4 },
  { scale: 0.64, shadows: 0.5, occlusion: 0.5, particles: 0.3 },
  { scale: 0.57, shadows: 0.5, occlusion: 0.5, particles: 0.25 },
  { scale: 0.5, shadows: 0.5, occlusion: 0.5, particles: 0.2 },
];
/** The last step taken only to follow a display faster than 60 Hz. Beyond it, fewer pictures look better than fewer pixels. */
const SOFT = 4;
/** Milliseconds between pictures at which motion counts as smooth: 60 Hz, with some tolerance. */
const SMOOTH = 17.2;

/** Shares of the time between two pictures that the GPU may be busy: when looking for something that works, and before taking on more. */
const FULL = 0.88;
const ROOM = 0.7;
/** Share of late pictures that calls for less work at once, seconds over which it is judged, and pictures it takes. A single hitch is nobody's fault. */
const LATE = 0.25;
const JUDGE = 0.5;
const PICTURES = 8;
/** A little lateness all the time is seen as well. Six pictures or more, so that three hitches in a row do not count. */
const SELDOM = 0.03;
const JUDGE_LONG = 4;
const PICTURES_LONG = 6;
/** Steps down at a time: what is measured under strain is not exact. */
const STRIDE = 4;
/** Seconds without late pictures before a step up is tried, when the measurements say that it fits and when they do not, and before the next one. */
const CALM = 1.5;
const PROBE = 4;
const NEXT = 0.8;
/** Seconds until a step at which pictures came late gets another chance. Doubles every time. */
const BAR = 20;
const BAR_MOST = 300;
/** Measurements after a step that may still belong to the time before it. */
const STALE = 6;
/** Above this share of the time for the simulation alone, drawing less does not help any more. */
const SWAMPED = 0.75;
/** Of the GPU's time, if nobody can say what it was spent on. */
const SIMULATION_SHARE = 0.35;

export type Setting = 'scale' | 'shadows' | 'occlusion';

export interface Step { every: number; level: number }

/** Every way to draw on a display with this period, best first: all refreshes with up to SOFT, then every other one, and so on down to 60 Hz. */
export function steps(period: number): Step[] {
  const most = Math.max(1, Math.floor(SMOOTH / period)), out: Step[] = [];
  for (let every = 1; every <= most; every++) {
    const last = every === most ? LADDER.length - 1 : SOFT;
    for (let level = 0; level <= last; level++) out.push({ every, level });
  }
  return out;
}

const costOf = (q: Quality): number => 0.1 + 0.9 * q.scale ** 2 * (0.6 + 0.25 * q.shadows + 0.15 * q.occlusion);

export interface Load {
  /** Milliseconds per picture at full quality. */
  picture: number;
  /** Milliseconds of simulation per millisecond of real time. */
  simulation: number;
}

/** What became of the latest picture. */
export interface Picture {
  /** Refreshes since the one before. */
  refreshes: number;
  /** The GPU was still busy with earlier ones when it was due. */
  waited: boolean;
  ticks: number;
  /** Latest GPU times in milliseconds, where they can be measured. */
  drawing: number | null;
  tick: number | null;
  /** Time from handing over a picture to its completion, where nothing else can be measured. */
  busy: number | null;
}

export class Governor {
  quality: Readonly<Quality> = FULL_QUALITY;
  /** Refreshes per picture. Half of 120 Hz looks better than whatever comes out between the two. */
  every = 1;

  private active = true;
  private path = steps(1000 / 60);
  private period = 1000 / 60;
  private at = 0;
  /** What the person has set by hand and therefore stays as it is. */
  private readonly pinned = new Set<Setting>();
  private load: Load | null = null;
  /** How much longer things really take than the measurements say: other programs, the compositor, errors of the model. */
  private overhead = 1;
  private stale = 0;
  private seen = 0;
  private late = 0;
  private judged = 0;
  /** The same over a longer time. */
  private long = { seen: 0, late: 0, judged: 0 };
  private calm = 0;
  private clock = 0;
  private stepped = 0;
  /** Steps at which pictures came late, by index: how long they are left alone, and until when. */
  private readonly bars = new Map<number, { wait: number; until: number }>();

  /** Leaves a setting alone from now on. */
  pin(setting: Setting): void {
    this.pinned.add(setting);
    this.relearn();
    this.apply();
  }

  get enabled(): boolean { return this.active; }
  /** Off, everything is at its best. On again, all settings are open to change. */
  set enabled(on: boolean) {
    if (on === this.active) return;
    this.active = on;
    this.pinned.clear();
    this.at = 0;
    this.relearn();
    this.apply();
  }

  /** Pictures cost something else from now on: another size, another kind of lighting. */
  relearn(): void {
    this.load = null;
    this.rebase();
  }

  /** The pictures drawn at the moment say nothing: a scene is being built, or they are not drawn at `quality`. */
  hold(): void {
    this.stale = STALE;
    this.forget();
  }

  /** A first guess before anything has been measured: 0 for the best, 1 for the last step that is hard to see. */
  guess(strain: number): void {
    if (!this.active) return;
    this.at = Math.round(Math.min(1, strain) * SOFT);
    this.apply();
  }

  /** Another scene: what is known about the simulation no longer holds. */
  rebase(): void {
    if (this.load) this.load.simulation = 0;
    this.hold();
    this.calm = 0;
    this.overhead = 1;
    this.bars.clear();
  }

  /** After every picture. */
  after(period: number, p: Picture): void {
    if (!this.active) return;
    if (Math.abs(period - this.period) > 0.08 * this.period) this.follow(period);
    const seconds = (p.refreshes * this.period) / 1000;
    this.measure(p);
    // The page itself can be late too. Drawing less would not help that.
    const mine = p.waited || (this.load !== null && this.share(this.path[this.at]!) > 0.6);
    const late = p.refreshes > this.every && mine ? 1 : 0, { long } = this;
    this.seen++;
    this.late += late;
    this.judged += seconds;
    long.seen++;
    long.late += late;
    long.judged += seconds;
    this.calm += seconds;
    this.clock += seconds;
    if (this.judged < JUDGE || this.seen < PICTURES) return;
    if (this.late > LATE * this.seen) this.lower(this.load ? this.find(FULL) : this.at + 2);
    else if (long.judged > JUDGE_LONG) {
      if (long.late > SELDOM * long.seen && long.late >= PICTURES_LONG) this.lower(this.at + 1);
      this.long = { seen: 0, late: 0, judged: 0 };
    } else if (this.late <= 0.05 * this.seen) this.raise(this.judged);
    this.seen = 0;
    this.late = 0;
    this.judged = 0;
  }

  /** The best step on this display that keeps the GPU busy for no more than `share` of the time. */
  private find(share: number): number {
    const i = this.path.findIndex((s) => this.share(s) <= share);
    if (i >= 0) return i;
    // The simulation alone is too much. Giving up the picture for it would gain little.
    const { picture, simulation } = this.load!, enough = this.path.findIndex((s) => s.every === this.path.at(-1)!.every
      && s.level >= SOFT && picture * costOf(this.qualityOf(s)) <= 0.4 * simulation * s.every * this.period);
    return enough >= 0 ? enough : this.path.length - 1;
  }

  /** Share of the time between two pictures that the GPU would be busy. */
  private share(s: Step): number {
    const { picture, simulation } = this.load!;
    return this.overhead * ((picture * costOf(this.qualityOf(s))) / (s.every * this.period) + simulation);
  }

  private qualityOf({ level }: Step): Readonly<Quality> {
    if (this.pinned.size === 0) return LADDER[level]!;
    const q = { ...LADDER[level]! };
    for (const setting of this.pinned) q[setting] = 1;
    return q;
  }

  private measure({ ticks, refreshes, drawing, tick, busy }: Picture): void {
    if (this.stale > 0) {
      this.stale--;
      return;
    }
    const elapsed = refreshes * this.period;
    let picture = drawing, simulation = tick === null ? 0 : tick * ticks;
    if (picture === null) {
      if (busy === null) return;
      simulation = ticks > 0 ? SIMULATION_SHARE * busy : 0;
      picture = busy - simulation;
    }
    const now: Load = { picture: picture / costOf(this.quality), simulation: simulation / elapsed };
    const weight = this.load ? 0.12 : 1;
    this.load ??= now;
    this.load.picture += (now.picture - this.load.picture) * weight;
    this.load.simulation += (now.simulation - this.load.simulation) * weight;
  }

  private lower(wanted: number): void {
    this.calm = 0;
    // Drawing less does not make up for a simulation that takes all the time.
    if (this.load && this.load.simulation > SWAMPED && this.at >= wanted) return;
    if (wanted <= this.at) this.overhead = Math.min(4, this.overhead * 1.2);
    const wait = Math.min(BAR_MOST, 2 * (this.bars.get(this.at)?.wait ?? BAR / 2));
    this.bars.set(this.at, { wait, until: this.clock + wait });
    this.go(Math.min(Math.max(wanted, this.at + 1), this.at + STRIDE));
  }

  private raise(seconds: number): void {
    // What was learnt under other circumstances is forgotten within a minute or two.
    this.overhead = Math.max(1, this.overhead * (1 - 0.01 * seconds));
    const next = this.at - 1, bar = this.bars.get(next);
    if (next < 0 || this.clock - this.stepped < NEXT || (bar && this.clock < bar.until)) return;
    // A graphics card with little to do slows its clock and seems busier than it is, so now and then it is asked for more all the same.
    const fits = this.load !== null && this.find(ROOM) <= next;
    if (this.calm < (fits ? CALM : PROBE)) return;
    this.go(next);
    if (!fits) this.calm = 0;
  }

  private go(index: number): void {
    this.at = Math.min(this.path.length - 1, Math.max(0, index));
    this.stale = STALE;
    this.stepped = this.clock;
    this.long = { seen: 0, late: 0, judged: 0 };
    this.apply();
  }

  private apply(): void {
    const step = this.path[this.at]!;
    this.every = step.every;
    const next = this.qualityOf(step);
    if ((Object.keys(next) as (keyof Quality)[]).some((k) => next[k] !== this.quality[k])) this.quality = next;
  }

  private follow(period: number): void {
    const { level } = this.path[this.at]!;
    this.period = period;
    this.path = steps(period);
    this.bars.clear();
    this.at = this.path.findIndex((s) => s.level === level);
    this.apply();
    this.forget();
  }

  private forget(): void {
    this.seen = 0;
    this.late = 0;
    this.judged = 0;
    this.long = { seen: 0, late: 0, judged: 0 };
  }
}
