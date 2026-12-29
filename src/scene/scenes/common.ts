// Palette and small helpers shared by the scenes.

import type { MaterialDesc, SceneOption, SceneRuntime, Vec3 } from '../types.ts';
import type { SceneBuilder } from '../builder.ts';

/** Pigment-like sRGB colours. Scenes pick a few each, so they look distinct but related. */
export const PIGMENT = {
  vermilion: [0.83, 0.27, 0.17],
  oxblood: [0.5, 0.14, 0.14],
  ochre: [0.82, 0.6, 0.22],
  sienna: [0.66, 0.38, 0.22],
  umber: [0.36, 0.27, 0.2],
  bone: [0.9, 0.86, 0.76],
  chalk: [0.95, 0.94, 0.9],
  blush: [0.89, 0.62, 0.58],
  rose: [0.76, 0.36, 0.46],
  sage: [0.6, 0.68, 0.48],
  moss: [0.34, 0.45, 0.28],
  verdigris: [0.24, 0.6, 0.53],
  teal: [0.12, 0.42, 0.45],
  prussian: [0.1, 0.22, 0.4],
  cerulean: [0.27, 0.52, 0.72],
  plum: [0.4, 0.22, 0.42],
  slate: [0.42, 0.46, 0.5],
  charcoal: [0.24, 0.245, 0.27],
  /** For metals: what they reflect is all there is to see of them, so they have to be lighter than paint. */
  iron: [0.46, 0.47, 0.5],
} as const satisfies Record<string, readonly [number, number, number]>;

export type Pigment = keyof typeof PIGMENT;

export function paint(b: SceneBuilder, color: Pigment | Vec3, extra: Omit<MaterialDesc, 'color'> = {}): number {
  const rgb: Vec3 = typeof color === 'string' ? [...PIGMENT[color]] : color;
  return b.material({ color: rgb, ...extra });
}

export const paints = (b: SceneBuilder, colors: readonly (Pigment | Vec3)[], extra: Omit<MaterialDesc, 'color'> = {}): number[] =>
  colors.map((c) => paint(b, c, extra));

/** The ground used by most scenes: a quiet checker that gives the eye a sense of scale. */
export function floor(b: SceneBuilder, color: Vec3 = [0.8, 0.76, 0.69], friction = 0.7): number {
  return b.ground({ material: b.material({ color, roughness: 0.93, pattern: 4 }), friction });
}

/** The value of an option, falling back to its default and clamped to its range. */
export function read(options: Record<string, number>, o: SceneOption): number {
  const x = options[o.id];
  return x === undefined || !Number.isFinite(x) ? o.value : Math.min(o.max, Math.max(o.min, x));
}

/** The present value of a `live` option while a scene runs that was built with `options`. */
export const present = (rt: SceneRuntime, options: Record<string, number>, o: SceneOption): number => read(rt.options ?? options, o);

/** A log-scale count slider. */
/** `auto`: the most that the scene opens with by itself on a fast graphics card. */
export const countOption = (id: string, label: string, min: number, max: number, value: number, auto?: number): SceneOption => ({
  id, label, min, max, value, step: 1, scale: 'log', auto,
});

export const integerOption = (id: string, label: string, min: number, max: number, value: number): SceneOption => ({
  id, label, min, max, value, step: 1,
});

/** Runs `fire` on the tick the action key goes down, not while it is held. */
export function onAction(fire: (rt: SceneRuntime) => void): (rt: SceneRuntime) => void {
  let held = false;
  return (rt) => {
    if (rt.input.action && !held) fire(rt);
    held = rt.input.action;
  };
}

/** Angular velocity of a ball of radius r that rolls without slipping on flat ground at velocity v. */
export const rollingSpin = (v: Vec3, r: number): Vec3 => [v[2] / r, 0, -v[0] / r];
