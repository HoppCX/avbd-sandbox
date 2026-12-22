// The address bar as a save game: #scene=cards&o.levels=12&p.iterations=20&c=0,1,0,9,0.4,0.2
import type { CameraDesc, SceneOption, SolverParams, Vec3 } from '../scene/types.ts';

export interface HashState {
  scene: string | null;
  options: Record<string, number>;
  params: Partial<SolverParams>;
  camera: CameraDesc | null;
}

const NUMBERS = [
  'dt', 'substeps', 'iterations', 'alpha', 'contactAlpha', 'beta', 'gamma', 'kStart', 'kMax', 'vbdStiffness', 'frictionScale', 'linearDamping', 'angularDamping', 'contactSlop',
] as const satisfies readonly (keyof SolverParams)[];
const FLAGS = ['stiffnessRescaling', 'postStabilize'] as const satisfies readonly (keyof SolverParams)[];
/** The ranges of the sliders, and a little more for the two counts. Links typed by hand must not be able to hang the browser or blow up a scene. */
export const LIMITS: Readonly<Record<(typeof NUMBERS)[number], readonly [number, number]>> = {
  dt: [1 / 1000, 1 / 15], substeps: [1, 40], iterations: [1, 500], alpha: [0, 1], contactAlpha: [0, 1], beta: [0, 1000], gamma: [0, 0.999], kStart: [0.001, 1000],
  kMax: [1, 1e12], vbdStiffness: [1e2, 1e9], frictionScale: [0, 2], linearDamping: [0, 10], angularDamping: [0, 10], contactSlop: [0, 0.1],
};
/** m/s^2, each way along each axis. */
const MOST_GRAVITY = 25;

const short = (x: number): string => String(Number(x.toPrecision(5)));

/** `params` should hold only what differs from the scene's own values. */
export function encodeHash(s: HashState): string {
  const parts = s.scene === null ? [] : [`scene=${encodeURIComponent(s.scene)}`];
  for (const [id, value] of Object.entries(s.options)) parts.push(`o.${encodeURIComponent(id)}=${short(value)}`);
  for (const [key, value] of Object.entries(s.params)) {
    const text = Array.isArray(value) ? value.map(short).join(',') : typeof value === 'number' ? short(value) : typeof value === 'boolean' ? (value ? '1' : '0') : value;
    parts.push(`p.${key}=${text}`);
  }
  if (s.camera) parts.push(`c=${[...s.camera.target, s.camera.distance, s.camera.yaw, s.camera.pitch].map(short).join(',')}`);
  return parts.length > 0 ? `#${parts.join('&')}` : '';
}

/** Ignores whatever it does not understand. */
export function decodeHash(hash: string): HashState {
  const out: HashState = { scene: null, options: {}, params: {}, camera: null };
  for (const [key, text] of new URLSearchParams(hash.replace(/^#/, ''))) {
    const values = text.split(',').map(Number);
    const finite = text !== '' && values.every(Number.isFinite);
    if (key === 'scene') out.scene = text;
    else if (key.startsWith('o.') && finite) out.options[key.slice(2)] = values[0]!;
    else if (key === 'c' && finite && values.length === 6 && values[3]! > 0) {
      out.camera = { target: values.slice(0, 3) as Vec3, distance: values[3]!, yaw: values[4]!, pitch: values[5]! };
    } else if (key.startsWith('p.')) readParam(out.params, key.slice(2), text, finite ? values : []);
  }
  return out;
}

function readParam(params: Partial<SolverParams>, name: string, text: string, values: number[]): void {
  if (name === 'method' && (text === 'avbd' || text === 'vbd')) params.method = text;
  else if (name === 'gravity' && values.length === 3) params.gravity = values.map((g) => Math.min(MOST_GRAVITY, Math.max(-MOST_GRAVITY, g))) as Vec3;
  else for (const key of FLAGS) if (key === name && (text === '0' || text === '1')) params[key] = text === '1';
  for (const key of NUMBERS) {
    if (key !== name || values.length !== 1) continue;
    const [lo, hi] = LIMITS[key];
    if (values[0]! < 0) continue;
    const x = Math.min(hi, Math.max(lo, values[0]!));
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
  const stepped = o.scale === 'log' ? (Number.isInteger(o.step) ? Math.round(value) : value) : o.min + Math.round((value - o.min) / o.step) * o.step;
  return Math.min(o.max, Math.max(o.min, Number(stepped.toPrecision(12))));
}
