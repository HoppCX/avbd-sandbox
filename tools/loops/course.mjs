// What a loop shows when: which moment of the simulation each frame shows, and from where the camera looks at it.

/** Goes from 0 to 1 and starts and arrives softly. @param {number} t */
const ease = (t) => t * t * (3 - 2 * t);

/** @typedef {readonly (readonly [tick: number, pace: number])[]} PaceKeys ticks since the first frame, and simulated seconds per second of the film */

/** @param {number | PaceKeys} pace @param {number} tick */
export function paceAt(pace, tick) {
  if (typeof pace === 'number') return pace;
  const next = pace.findIndex(([at]) => at > tick);
  if (next <= 0) return pace.at(next)[1];
  const [from, a] = pace[next - 1], [to, b] = pace[next];
  return a + (b - a) * ease((tick - from) / (to - from));
}

/** Steps per frame in which the pace is added up. */
const STEPS = 32;

/**
 * The moment of every frame, in ticks since the start of the scene. 12.25 is a quarter of the way from tick 12 to tick 13.
 * @param {{ first?: number, ticks: number, pace?: number | PaceKeys, fps: number, rate?: number }} loop `rate`: ticks per simulated second
 */
export function moments({ first = 0, ticks, pace = 1, fps, rate = 60 }) {
  if ((typeof pace === 'number' ? [pace] : pace.map((p) => p[1])).some((p) => !(p > 0))) throw new RangeError('Time has to go on: a pace must be above 0.');
  const out = [];
  for (let tick = 0; tick < ticks - 1e-6;) {
    // Free of the dust that adding up leaves: a frame at a whole tick shows just that.
    out.push(Number((first + tick).toFixed(6)));
    for (let i = 0; i < STEPS; i++) tick += (paceAt(pace, tick) * rate) / fps / STEPS;
  }
  return out;
}

/** @typedef {{ target: [number, number, number], distance: number, yaw: number, pitch: number, fov?: number }} View */
/** @typedef {View & { at?: number }} CameraKey `at`: share of the film, 0 to 1 */

/**
 * The camera between its keys. It leaves the first and reaches the last softly, passes those in between without a stop, and never overshoots.
 * @param {readonly CameraKey[]} keys @param {number} share of the film @returns {View}
 */
export function viewAt(keys, share) {
  const times = keys.map((k, i) => k.at ?? (keys.length > 1 ? i / (keys.length - 1) : 0));
  // A distance feels even when it changes by the same factor in the same time.
  const rows = keys.map((k) => [...k.target, Math.log(k.distance), k.yaw, k.pitch, k.fov ?? keys[0].fov ?? 0]);
  const next = times.findIndex((t) => t > share);
  const values = next === 0 || keys.length === 1 ? rows[0] : next < 0 ? rows.at(-1) : rows[next].map((_, c) => between(times, rows.map((r) => r[c]), next - 1, share));
  const [x, y, z, distance, yaw, pitch, fov] = values;
  return { target: [x, y, z], distance: Math.exp(distance), yaw, pitch, ...(fov > 0 && { fov }) };
}

/** Cubic interpolation with the slopes of Fritsch and Butland, which keep it between its keys. At both ends it stands still. */
function between(times, values, i, at) {
  const slope = (k) => (values[k + 1] - values[k]) / (times[k + 1] - times[k]);
  const tangent = (k) => {
    if (k === 0 || k === times.length - 1) return 0;
    const a = slope(k - 1), b = slope(k);
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  };
  const h = times[i + 1] - times[i], t = (at - times[i]) / h, s = ease(t);
  return values[i] * (1 - s) + values[i + 1] * s + h * t * (1 - t) * (tangent(i) * (1 - t) - tangent(i + 1) * t);
}

/** Milliseconds that each of `count` frames stays. The format wants whole ones; the sum is right all the same. */
export const durations = (count, fps) => Array.from({ length: count }, (_, i) => Math.round(((i + 1) * 1000) / fps) - Math.round((i * 1000) / fps));

/** How much of the first frame shows in frame `i`: nothing until the last `fade` frames, and almost everything in the last. */
export const seam = (i, count, fade) => Math.max(0, i - (count - 1 - fade)) / (fade + 1);
