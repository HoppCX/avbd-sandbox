// One scene, solved twice: as it is, and once more with something changed. What can be changed, what the two sides are called, and which
// scenes are worth it. The second world itself is in twin.ts, the picture of both in src/render/split.ts.
import type { SceneDef, SceneDesc, SolverParams } from '../scene/types.ts';
import type { SimStats } from '../sim/types.ts';
import { snap } from './hash.ts';

/** What the second world does differently. `method` is the other one, whichever the first world uses. */
export type Rival = { by: 'method' } | { by: 'iterations' | 'alpha' | 'beta'; value: number };
export type RivalKind = Rival['by'];
export const RIVAL_KINDS: readonly RivalKind[] = ['method', 'iterations', 'alpha', 'beta'];
export const PLAIN_VBD: Rival = { by: 'method' };

/** Where a kind of change starts: far enough from the scene's own value to show. */
export function rivalOf(by: RivalKind, params: Readonly<SolverParams>): Rival {
  switch (by) {
    case 'method': return PLAIN_VBD;
    case 'iterations': return { by, value: params.iterations > 3 ? Math.max(1, Math.round(params.iterations / 6)) : 10 };
    case 'alpha': case 'beta': return { by, value: 0 };
  }
}

/** The parameters of the second world: those of the first, but for one. */
export function rivalParams(params: Readonly<SolverParams>, rival: Rival): SolverParams {
  switch (rival.by) {
    case 'method': return { ...params, method: params.method === 'avbd' ? 'vbd' : 'avbd' };
    // The scene lets contacts forget less of their error than joints. Here one number stands for both.
    case 'alpha': return { ...params, alpha: rival.value, contactAlpha: rival.value };
    default: return { ...params, [rival.by]: rival.value };
  }
}

// ----------------------------------------------------------------------------------------------------------------------- names

/** "**AVBD**, 20 iterations" */
export interface SideName { method: string; detail: string }

const iterations = (n: number): string => `${n} iteration${n === 1 ? '' : 's'}`;

function nameOf(params: Readonly<SolverParams>, by: RivalKind): SideName {
  const method = params.method.toUpperCase();
  if (by === 'alpha') return { method, detail: `\u03b1 = ${params.alpha}` };
  if (by === 'beta') return { method, detail: `\u03b2 = ${params.beta}` };
  return { method, detail: iterations(params.iterations) };
}

export function sideNames(params: Readonly<SolverParams>, rival: Rival): [SideName, SideName] {
  return [nameOf(params, rival.by), nameOf(rivalParams(params, rival), rival.by)];
}

// --------------------------------------------------------------------------------------------------------------------- readings

/** Which of the measured errors tells most about a scene. */
export type ErrorKind = 'joints' | 'contacts';

/** Null for scenes that hang on soft springs: there is no error to measure in those, only where things end up. */
export function errorKind(scene: Pick<SceneDesc, 'joints' | 'springs'>): ErrorKind | null {
  if (scene.joints.length > 0 || scene.springs.some((s) => s.mode !== 'spring')) return 'joints';
  return scene.springs.length > 0 ? null : 'contacts';
}
export const errorOf = (stats: Readonly<SimStats>, kind: ErrorKind): number => (kind === 'joints' ? stats.maxJointError : stats.maxPenetration);

export interface Readings {
  kind: ErrorKind | null;
  /** Metres, the largest of the last second, left and right. Null before anything has been measured. */
  errors: readonly [number, number] | null;
  /** Metres between a body and its twin on the other side, on average over all that can move. */
  apart: number | null;
}
export const NO_READINGS: Readings = { kind: null, errors: null, apart: null };

/** Millimetres up to a metre, so that both sides of a comparison are in the same unit. */
export function lengthText(metres: number): string {
  if (!Number.isFinite(metres)) return '\u221e';
  if (metres >= 1) return `${metres >= 100 ? Math.round(metres) : Number(metres.toPrecision(2))} m`;
  const mm = metres * 1000;
  return mm < 0.05 ? '0 mm' : `${mm < 1 ? mm.toFixed(1) : Number(mm.toPrecision(2))} mm`;
}

/** What stands under the name of each side. */
export function readingLines({ kind, errors, apart }: Readings): [string[], string[]] {
  const error = (metres: number): string => (kind === 'joints' ? `joints off by up to ${lengthText(metres)}` : `overlap up to ${lengthText(metres)}`);
  const both: [string[], string[]] = kind && errors ? [[error(errors[0])], [error(errors[1])]] : [[], []];
  if (apart !== null) both[1].push(`${lengthText(apart)} apart on average`);
  return both;
}

/** The largest of the latest values. One that changes sixty times a second cannot be read. */
export class Peak {
  private samples: { time: number; value: number }[] = [];
  constructor(private readonly seconds = 1) {}

  push(time: number, value: number): void {
    this.samples = this.samples.filter((s) => s.time > time - this.seconds && s.time < time);
    this.samples.push({ time, value });
  }

  get value(): number | null { return this.samples.length > 0 ? Math.max(...this.samples.map((s) => s.value)) : null; }
}

// ---------------------------------------------------------------------------------------------------------------------- scenes

/** Scenes in which something visibly goes wrong on the other side, and what: the caption says so where it offers the comparison. */
export const OFFERS: Readonly<Record<string, { rival: Rival; fate: string }>> = {
  cards: { rival: PLAIN_VBD, fate: 'There the same tower does not stand.' },
  springs: { rival: PLAIN_VBD, fate: 'There the same line of blocks drops to the ground.' },
  arch: { rival: PLAIN_VBD, fate: 'There the same arch falls in.' },
  pendulum: { rival: PLAIN_VBD, fate: 'There the same ball swings too slowly.' },
  stack: { rival: PLAIN_VBD, fate: 'There the same stack never comes to rest.' },
  wall: { rival: PLAIN_VBD, fate: 'There the same wall gives where it should break.' },
  chains: { rival: { by: 'iterations', value: 3 }, fate: 'With three iterations the same chain slips off.' },
};
export const offeredRival = (def: SceneDef | null): Rival => (def && OFFERS[def.id]?.rival) || PLAIN_VBD;

/** Bodies up to which a scene is solved twice. All plates stay below it as they open. */
export const MOST_BODIES = 16_000;

/**
 * Options that keep a scene of `bodies` within `most` of them, or null if that cannot be done. The slider that counts them, which is on a
 * logarithmic scale, goes down in proportion; if that is not enough, others that count something follow in steps of a quarter.
 */
export function smallerOptions(def: SceneDef, options: Readonly<Record<string, number>>, bodies: number, most = MOST_BODIES): Record<string, number> | null {
  const counts = (def.options ?? []).filter((o) => Number.isInteger(o.step) && o.min > 0 && o.max > 2 * o.min).sort((a, b) => Number(b.scale === 'log') - Number(a.scale === 'log'));
  const smaller = { ...options };
  for (const o of counts) {
    let value = smaller[o.id] ?? o.value;
    while (value > o.min) {
      value = Math.min(value - o.step, snap(o, value * (o.scale === 'log' ? Math.min(0.9, (0.95 * most) / bodies) : 0.75)));
      smaller[o.id] = value;
      bodies = def.build(smaller).bodies.length;
      if (bodies <= most) return smaller;
    }
  }
  return null;
}

/** The divider stays this far from the edges, as a share of the window, so that a hand can always find it again. */
const EDGE = 0.02;
export const clampDivider = (at: number): number => Math.min(1 - EDGE, Math.max(EDGE, at));
