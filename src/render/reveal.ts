// How a scene arrives. Its pieces are set down one after another, from the ground up and from the middle outwards, while the grid is drawn and
// the light comes up. The motion itself is in wgsl/reveal.wgsl: it only moves what is drawn, never the bodies, and it ends exactly on their poses.

import type { SceneDesc, Vec3 } from '../scene/types.ts';

/** From an empty plate to the finished scene. The clock may run faster than real time, for scenes that replace another. */
export const REVEAL_SECONDS = 1.2;
/** Seconds that one piece takes. The rest is the time between the first piece and the last. */
const TRAVEL = 0.55;
/** How much a metre to the side delays a piece, compared with a metre up. */
const SIDEWAYS = 0.4;

/** Where the wave starts and how far it has to go; `radius` is that of the scene, seen from above. */
export interface Extent { origin: Vec3; length: number; radius: number }

/** `length` is chosen so that the last piece of the scene is the last to arrive, whether it stands tall or wide. */
export function extentOf(scene: Pick<SceneDesc, 'bodies' | 'visuals' | 'surfaces'>): Extent {
  const points: Vec3[] = [];
  const add = (body: number): void => void points.push(scene.bodies[body]!.pos);
  for (const v of scene.visuals) if (v.shape.type !== 'plane') add(v.body);
  for (const s of scene.surfaces) s.triangles.forEach(add);
  if (points.length === 0) return { origin: [0, 0, 0], length: 1, radius: 1 };
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of points) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, p[k]!); hi[k] = Math.max(hi[k]!, p[k]!); }
  const origin: Vec3 = [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
  const wave = (p: Vec3): number => p[1] - origin[1] + SIDEWAYS * Math.hypot(p[0] - origin[0], p[2] - origin[2]);
  const radius = Math.max(0.5, Math.hypot(hi[0] - lo[0], hi[2] - lo[2]) / 2, (hi[1] - lo[1]) / 2);
  return { origin, radius, length: points.reduce((most, p) => Math.max(most, wave(p)), 0.1) };
}

/** Seconds in which the picture of the previous scene fades. The first pieces of the next are on their way by then. */
const FADE = 0.4;
/** Share of the previous scene's picture that is still to be seen, 1 .. 0. */
export const remainder = (seconds: number): number => (seconds < FADE ? 1 - smooth(seconds / FADE) : 0);

export interface Arrival {
  /** For the shaders: origin of the wave and 1 / length; then seconds, latest start of a piece, 1 / its time, metres it comes down. */
  wave: number[];
  clock: number[];
  /** Metres from the middle that the pen has drawn the grid. */
  grid: number;
  /** 0 .. 1, strength of the key light. */
  light: number;
}

const smooth = (x: number): number => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/** `size`: how far the camera is from what it looks at. */
export function arrivalAt(seconds: number, { origin, length }: Extent, size: number): Arrival {
  const over = !(seconds < REVEAL_SECONDS);
  const u = over ? 1 : Math.max(0, seconds) / REVEAL_SECONDS;
  return {
    wave: [...origin, 1 / length],
    // A clock that has run out tells the shaders to leave everything alone.
    clock: [over ? 1e9 : Math.max(0, seconds), REVEAL_SECONDS - TRAVEL, 1 / TRAVEL, Math.min(0.18 * length, 0.1 * size)],
    grid: over ? 1e9 : size * 5 * u * u,
    light: smooth(u * 1.4),
  };
}
