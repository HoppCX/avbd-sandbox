// Palette and small helpers shared by the scenes.

import type { MaterialDesc, SceneOption, SceneRuntime, Vec3 } from '../types.ts';
import type { SceneBuilder } from '../builder.ts';
import * as v3 from '../../math/vec.ts';

/**
 * sRGB colours of a materials cabinet: mineral pigments, stoneware, metals. Muted, so that form and light do the talking, and so that one strong
 * colour in a scene means something. Scenes pick a few each.
 */
export const PIGMENT = {
  vermilion: [0.8, 0.25, 0.14],
  oxblood: [0.38, 0.09, 0.09],
  ochre: [0.76, 0.57, 0.3],
  sienna: [0.54, 0.33, 0.21],
  umber: [0.25, 0.19, 0.155],
  bone: [0.87, 0.835, 0.77],
  chalk: [0.93, 0.925, 0.9],
  blush: [0.8, 0.66, 0.59],
  rose: [0.63, 0.37, 0.34],
  sage: [0.58, 0.63, 0.55],
  moss: [0.27, 0.34, 0.28],
  verdigris: [0.3, 0.53, 0.5],
  teal: [0.11, 0.33, 0.37],
  prussian: [0.085, 0.16, 0.27],
  cerulean: [0.34, 0.52, 0.65],
  plum: [0.29, 0.2, 0.31],
  slate: [0.38, 0.41, 0.45],
  charcoal: [0.17, 0.175, 0.19],
  /** For metals: what they reflect is all there is to see of them, so they have to be lighter than paint. */
  iron: [0.52, 0.53, 0.56],
  steel: [0.74, 0.75, 0.77],
  brass: [0.83, 0.63, 0.36],
  copper: [0.83, 0.5, 0.36],
} as const satisfies Record<string, readonly [number, number, number]>;

export type Pigment = keyof typeof PIGMENT;

/** Sweeps for things that come in a row, each from dark to light in even steps, as the scales of a plot do. */
export const RAMP = {
  ember: [PIGMENT.oxblood, PIGMENT.vermilion, PIGMENT.copper, PIGMENT.ochre, PIGMENT.bone],
  tide: [PIGMENT.prussian, PIGMENT.teal, PIGMENT.verdigris, PIGMENT.sage, PIGMENT.bone],
} as const;

/** A colour of a sweep, `t` from 0 to 1. */
export function shadeOf(ramp: (typeof RAMP)[keyof typeof RAMP], t: number): Vec3 {
  const at = Math.min(1, Math.max(0, t)) * (ramp.length - 1), k = Math.min(ramp.length - 2, Math.floor(at));
  return v3.lerp([...ramp[k]!], [...ramp[k + 1]!], at - k);
}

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
