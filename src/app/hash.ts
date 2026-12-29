// The address bar as a save game: #scene=cards&o.levels=12&p.iterations=20&c=0,1,0,9,0.4,0.2
import type { CameraDesc, SceneOption, SolverParams, Vec3 } from '../scene/types.ts';
import { numberToWord, wordToNumber } from '../scene/glyphs.ts';
import { MOST_GRAVITY, MOST_WIND, PARAM_LIMITS } from '../sim/defaults.ts';
import type { Rival } from './compare.ts';

export interface HashState {
  scene: string | null;
  options: Record<string, number>;
  params: Partial<SolverParams>;
  camera: CameraDesc | null;
  /** What the other side of a comparison does differently, and where the divider stands, 0..1. */
  compare: { rival: Rival; at: number } | null;
}

const FLAGS = ['stiffnessRescaling', 'postStabilize'] as const satisfies readonly (keyof SolverParams)[];
/** Metres: how far from the middle a link may look at, and from how far away. The wheel goes no further either. */
const MOST_REMOTE = 10_000;
const DISTANCES = [0.25, 2000] as const;

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const short = (x: number): string => String(Number(x.toPrecision(5)));

/** Words are written out, w.word=HAPPY-2027: nobody would click on a number. Blanks and hearts need signs that survive in an address. */
const wordToLink = (value: number): string => numberToWord(value).replaceAll(' ', '-').replaceAll('\u2665', '*');
const linkToWord = (text: string): number => wordToNumber(text.replaceAll('-', ' '));

/** `params` should hold only what differs from the scene's own values. `words`: options whose value stands for a word. */
export function encodeHash(s: HashState, words: readonly string[] = []): string {
  const parts = s.scene === null ? [] : [`scene=${encodeURIComponent(s.scene)}`];
  for (const [id, value] of Object.entries(s.options)) {
    const word = words.includes(id);
    parts.push(`${word ? 'w' : 'o'}.${encodeURIComponent(id)}=${word ? wordToLink(value) : short(value)}`);
  }
  for (const [key, value] of Object.entries(s.params)) {
    const text = Array.isArray(value) ? value.map(short).join(',') : typeof value === 'number' ? short(value) : typeof value === 'boolean' ? (value ? '1' : '0') : value;
    parts.push(`p.${key}=${text}`);
  }
  if (s.camera) parts.push(`c=${[...s.camera.target, s.camera.distance, s.camera.yaw, s.camera.pitch].map(short).join(',')}`);
  if (s.compare) parts.push(`vs=${s.compare.rival.by === 'method' ? 'method' : `${s.compare.rival.by},${short(s.compare.rival.value)}`}`, `at=${s.compare.at.toFixed(3)}`);
  return parts.length > 0 ? `#${parts.join('&')}` : '';
}

/** Ignores whatever it does not understand. */
export function decodeHash(hash: string): HashState {
  const out: HashState = { scene: null, options: {}, params: {}, camera: null, compare: null };
  let at = 0.5;
  for (const [key, text] of new URLSearchParams(hash.replace(/^#/, ''))) {
    const values = text.split(',').map(Number);
    const finite = text !== '' && values.every(Number.isFinite);
    if (key === 'scene') out.scene = text;
    else if (key.startsWith('o.') && finite) out.options[key.slice(2)] = values[0]!;
    else if (key.startsWith('w.')) out.options[key.slice(2)] = linkToWord(text);
    else if (key === 'c' && finite && values.length === 6 && values[3]! > 0) {
      out.camera = {
        target: values.slice(0, 3).map((x) => clamp(x, -MOST_REMOTE, MOST_REMOTE)) as Vec3, distance: clamp(values[3]!, ...DISTANCES), yaw: values[4]! % (2 * Math.PI), pitch: clamp(values[5]!, -1.5, 1.54),
      };
    } else if (key.startsWith('p.')) readParam(out.params, key.slice(2), text, finite ? values : []);
    else if (key === 'at' && finite) at = Math.min(1, Math.max(0, values[0]!));
    else if (key === 'vs') {
      const rival = readRival(text);
      if (rival) out.compare = { rival, at };
    }
  }
  if (out.compare) out.compare.at = at;
  return out;
}

/** "method", "iterations,3" */
function readRival(text: string): Rival | null {
  const [by, number] = text.split(',');
  if (by === 'method') return { by };
  if (by !== 'iterations' && by !== 'alpha' && by !== 'beta') return null;
  const read: Partial<SolverParams> = {};
  readParam(read, by, number ?? '', number ? [Number(number)] : []);
  const value = read[by];
  return value === undefined || Number.isNaN(value) ? null : { by, value };
}

function readParam(params: Partial<SolverParams>, name: string, text: string, values: number[]): void {
  if (name === 'method' && (text === 'avbd' || text === 'vbd')) params.method = text;
  else if (name === 'gravity' && values.length === 3) params.gravity = values.map((g) => clamp(g, -MOST_GRAVITY, MOST_GRAVITY)) as Vec3;
  else if (name === 'wind' && values.length === 3) params.wind = values.map((v) => clamp(v, -MOST_WIND, MOST_WIND)) as Vec3;
  else for (const key of FLAGS) if (key === name && (text === '0' || text === '1')) params[key] = text === '1';
  for (const key of Object.keys(PARAM_LIMITS) as (keyof typeof PARAM_LIMITS)[]) {
    if (key !== name || values.length !== 1) continue;
    const [lo, hi] = PARAM_LIMITS[key];
    if (values[0]! < 0) continue;
    const x = clamp(values[0]!, lo, hi);
    params[key] = key === 'substeps' || key === 'iterations' ? Math.round(x) : x;
  }
}

/** The entries of `now` that differ from `base`. */
export function changed<T extends object>(now: Readonly<T>, base: Readonly<Partial<T>>): Partial<T> {
  const same = (a: unknown, b: unknown): boolean => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]));
  return Object.fromEntries(Object.entries(now).filter(([key, value]) => !same(value, base[key as keyof T]))) as Partial<T>;
}

/** The value of an option that its slider would give, for links and numbers typed by hand. */
export function snap(o: SceneOption, value: number): number {
  if (o.kind === 'word') return Math.min(o.max, Math.max(o.min, Math.round(value)));
  const stepped = o.scale === 'log' ? (Number.isInteger(o.step) ? Math.round(value) : value) : o.min + Math.round((value - o.min) / o.step) * o.step;
  return Math.min(o.max, Math.max(o.min, Number(stepped.toPrecision(12))));
}
