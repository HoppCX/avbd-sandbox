// From what happened in the world to what is heard of it at the camera.
import * as v3 from '../math/vec.ts';
import type { Vec3 } from '../scene/types.ts';
import type { Matter } from '../sim/matter.ts';
import type { Impact, ImpactSide } from '../sim/types.ts';
import type { Strike, Timbre } from './timbres.ts';

/** Where the listener is, and how large the scene is to him. */
export interface Ear {
  eye: Vec3;
  /** Unit vector to his right. */
  right: Vec3;
  /** Distance to what he looks at, metres. */
  focus: number;
  /** Simulated seconds per real second. */
  rate: number;
}

/** Heard one by one in a tick. The rest goes into the rumble. */
const MOST_PER_TICK = 10;
/** Seconds of simulated time in which the same body does not strike again, unless clearly harder. */
const REST = 0.07;
const HARDER = 1.6;
/** Level of a blow of one joule at the distance of the focus, dB, and what ten times the energy adds. The ear works in ratios, too. */
const ONE_JOULE = -15, PER_DECADE = 4.4;

/** Noise and thumps carry more than modes of the same peak. */
const LEVEL: Partial<Record<Timbre, number>> = { cloth: 0.3, rip: 0.4, thud: 0.75, card: 0.8, snap: 0.8, rubber: 1.3, brick: 1.15, stone: 1.1, wood: 1.15 };

/** A thousand of these together still do not rumble. */
const SOFT: ReadonlySet<Matter> = new Set(['cloth', 'jelly', 'card']);

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** Pan and loudness of a place. */
export function placeAt(point: Vec3, ear: Ear): { pan: number; near: number } {
  const to = v3.sub(point, ear.eye), distance = Math.max(1e-3, v3.length(to));
  // Things within the picture spread over about two thirds of the way between the loudspeakers.
  return { pan: clamp((v3.dot(to, ear.right) / distance) * 1.3, -0.85, 0.85), near: clamp(1.5 / (0.5 + distance / ear.focus), 0.02, 1.4) };
}

export class Listener {
  /** Tick and level of the latest strike of each body. */
  private recent = new Map<number, { tick: number; level: number }>();
  private seed = 0;
  /** Blows per tick lately. */
  private crowd = 0;

  /** Forgets everything about the previous world. */
  clear(): void { this.recent.clear(); this.crowd = 0; }

  /** `tick` is the length of one in seconds. Returns what to play and how much falls besides, 0..1. */
  hear(impacts: readonly Impact[], ear: Ear, tick: number): { strikes: Strike[]; rumble: number } {
    const strikes: Strike[] = [];
    let mass = 0, start = 0;
    while (start < impacts.length) {
      const { tick: now } = impacts[start]!;
      let end = start;
      while (end < impacts.length && impacts[end]!.tick === now) end++;
      const heard = impacts.slice(start, end)
        .map((i) => { const at = placeAt(i.point, ear); return { i, ...at, level: at.near * 10 ** ((ONE_JOULE + PER_DECADE * Math.log10(Math.max(1e-9, i.energy))) / 20) }; })
        .sort((a, b) => b.level - a.level);
      let played = 0;
      for (const { i, pan, near, level } of heard) {
        if (played < MOST_PER_TICK && level > 0.004 && this.rested(i, level, now * tick, tick)) {
          strikes.push(...this.strikesOf(i, Math.min(1, level), pan, near, ear.rate));
          played++;
        } else mass += (SOFT.has(i.a.matter) || SOFT.has(i.b.matter) ? 0.02 : 1) * Math.min(1, level) ** 2;
      }
      this.crowd += (heard.length - this.crowd) * 0.25;
      start = end;
    }
    if (this.recent.size > 4096) this.recent.clear();
    return { strikes, rumble: Math.min(1, 0.9 * Math.sqrt(mass)) };
  }

  private rested(i: Impact, level: number, time: number, tick: number): boolean {
    const lighter = i.a.mass > 0 && (i.b.mass === 0 || i.a.mass <= i.b.mass) ? i.a.body : i.b.body;
    const before = this.recent.get(lighter), ago = before ? time - before.tick * tick : Infinity;
    // Time may have been turned back.
    if (before && ago >= 0 && ago < REST && level < HARDER * before.level) return false;
    this.recent.set(lighter, { tick: i.tick, level });
    return true;
  }

  private strikesOf(i: Impact, gain: number, pan: number, near: number, rate: number): Strike[] {
    const { a, b } = i, seed = (): number => (this.seed = (this.seed + 0.6180339887) % 1);
    // Air and distance take the edge off, and in a heap most blows are muffled by what lies around them.
    const muffled = 1 / (1 + 0.05 * this.crowd);
    const hardness = clamp(0.2 + 0.25 * Math.log2(1 + i.speed), 0, 1) * clamp(0.4 + 0.6 * near, 0, 1) * muffled;
    const one = (timbre: Timbre, size: number, share: number, delay: number): Strike => ({
      timbre, size, gain: Math.min(1, gain * share * (LEVEL[timbre] ?? 1)), pan, hardness, rate, delay, seed: seed(),
    });
    // Anywhere within the tick, so that a hundred at once are a hundred and not one.
    const delay = seed() / 60;
    if (i.kind !== 'hit') {
      const side = a.matter === 'none' ? b : a;
      const frail = SOFT.has(side.matter);
      return [i.kind === 'break' ? one('snap', side.size, 0.8, delay) : frail ? one('rip', i.reach, 1, delay) : one('twang', clamp(i.reach, 0.05, 3), 0.9, delay)];
    }
    const out: Strike[] = [];
    const [light, heavy] = a.mass > 0 && (b.mass === 0 || a.mass <= b.mass) ? [a, b] : [b, a];
    const own = rings(light), other = rings(heavy);
    if (own) out.push(one(own, light.size, 0.35 + 0.65 * muffled, delay));
    if (other && other !== own) out.push(one(other, heavy.size || light.size, 0.6 * muffled, delay));
    // A weight on the floor, or two large weights: the thud of the mass behind the ring of the surface.
    const mass = Math.max(light.mass, heavy.mass === 0 ? 0 : Math.min(light.mass, heavy.mass));
    const weight = clamp((Math.log10(Math.max(1e-6, mass)) + 0.5) / 2.5, 0, 1);
    if (weight > 0.1 && gain > 0.03 && own !== 'cloth') out.push(one('thud', light.size / muffled, weight * (heavy.matter === 'floor' ? 1 : 0.6), delay));
    return out;
  }
}

const rings = ({ matter }: ImpactSide): Exclude<Timbre, 'thud'> | null => (matter === 'none' || matter === 'floor' ? null : matter);
