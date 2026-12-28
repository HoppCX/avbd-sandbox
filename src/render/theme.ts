// The two studio set-ups. Everything the page needs to blend with the canvas is exported from here.

import type { Vec3 } from '../scene/types.ts';
import { hexToLinear, toneMapInverse, type Rgb } from './color.ts';
import { normalize } from './math.ts';
import type { ThemeName } from './types.ts';

export interface Theme {
  /** The void at and below the horizon: the page background should use exactly this. */
  background: string;
  /** The void towards the zenith. */
  backgroundTop: string;
  /** Drafting ink: grid lines, and a text colour that belongs with the picture. */
  ink: string;
  /** Hover outline. The same value as --accent in src/ui/styles/tokens.css, so that picture and interface speak with one voice. */
  accent: string;
  lighting: Lighting;
}

/** Radiances are relative to a white matte surface facing the light, so they multiply albedo directly. */
export interface Lighting {
  /** Unit vector towards the key light. */
  sun: Vec3;
  /** Tangent of the light's angular radius: how fast shadows soften with distance from the caster. */
  sunTan: number;
  sunColor: Rgb;
  sky: Rgb;
  /** Ambient arriving from the horizon. */
  side: Rgb;
  /** A soft lamp opposite the key, as a multiple of `sky`. Without it all shaded sides of a box have one flat tone. */
  counter: number;
  /** Light bounced up from the lit ground. */
  bounce: Rgb;
  /** Radiance of the ground in full light, and how much more of each colour there is at the middle of the pool. */
  ground: Rgb;
  heart: Rgb;
  /** Of the dust that the ground gives. */
  dust: Rgb;
  /** Radii of the pool of light on the ground, in multiples of the size of the scene. */
  pool: [number, number];
  /** How much the sheet mirrors, as a multiple of what varnish would. */
  gloss: number;
  /** Strength of the ink grid. */
  grid: number;
  bloom: number;
}

const sunDir = (azimuthDeg: number, elevationDeg: number): Vec3 => {
  const a = (azimuthDeg * Math.PI) / 180, e = (elevationDeg * Math.PI) / 180;
  return normalize([Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)]);
};

const DAY_BACKGROUND = '#f4f1ea';
const NIGHT_BACKGROUND = '#10172a';

export const THEMES: Readonly<Record<ThemeName, Theme>> = {
  day: {
    background: DAY_BACKGROUND,
    backgroundTop: '#e9e6df',
    ink: '#3a4256',
    accent: '#c9341a',
    lighting: {
      sun: sunDir(-42, 47),
      sunTan: 0.055,
      sunColor: [1.0, 0.925, 0.815],
      sky: [0.43, 0.455, 0.5],
      side: [0.33, 0.34, 0.365],
      counter: 0.2,
      bounce: [0.37, 0.35, 0.315],
      ground: toneMapInverse(hexToLinear(DAY_BACKGROUND)),
      heart: [0, 0, 0],
      dust: [0.6, 0.57, 0.52],
      pool: [9, 32],
      gloss: 0.4,
      grid: 0.42,
      bloom: 0.05,
    },
  },
  night: {
    background: NIGHT_BACKGROUND,
    backgroundTop: '#0a0f1e',
    ink: '#8fa3cc',
    accent: '#ff6b4a',
    lighting: {
      sun: sunDir(-58, 44),
      sunTan: 0.05,
      sunColor: [1.42, 1.06, 0.68],
      sky: [0.085, 0.12, 0.205],
      side: [0.07, 0.095, 0.165],
      counter: 1.6,
      bounce: [0.1, 0.088, 0.085],
      ground: [0.044, 0.056, 0.098],
      heart: [0.75, 0.45, 0.2],
      dust: [0.4, 0.4, 0.44],
      pool: [0.6, 4.2],
      gloss: 1,
      grid: 0.2,
      bloom: 0.09,
    },
  },
};

/** Scene radiance of the void colours: the tone curve maps them back to the exact page colour at exposure 1. */
export function voidRadiance(theme: Theme): { low: Rgb; high: Rgb } {
  return { low: toneMapInverse(hexToLinear(theme.background)), high: toneMapInverse(hexToLinear(theme.backgroundTop)) };
}
