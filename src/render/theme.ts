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
  /** Brightness of the strip light behind the scene, which only shows in what shines, as a multiple of `sky`. */
  strip: number;
  bloom: number;
}

const sunDir = (azimuthDeg: number, elevationDeg: number): Vec3 => {
  const a = (azimuthDeg * Math.PI) / 180, e = (elevationDeg * Math.PI) / 180;
  return normalize([Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)]);
};

const DAY_BACKGROUND = '#eceef0';
const NIGHT_BACKGROUND = '#0b0c0e';

export const THEMES: Readonly<Record<ThemeName, Theme>> = {
  /** A white gallery on an overcast day. */
  day: {
    background: DAY_BACKGROUND,
    backgroundTop: '#dfe2e6',
    ink: '#39404a',
    accent: '#c4361a',
    lighting: {
      sun: sunDir(-42, 50),
      sunTan: 0.07,
      sunColor: [1.02, 0.97, 0.9],
      sky: [0.42, 0.45, 0.49],
      side: [0.32, 0.335, 0.36],
      counter: 0.35,
      bounce: [0.35, 0.35, 0.345],
      ground: toneMapInverse(hexToLinear(DAY_BACKGROUND)),
      heart: [0, 0, 0],
      dust: [0.58, 0.58, 0.57],
      pool: [9, 32],
      gloss: 0.6,
      grid: 0.3,
      strip: 0.5,
      bloom: 0.05,
    },
  },
  /** A photographer's studio: black walls, a dark satin floor, one large soft key and a strip light behind. */
  night: {
    background: NIGHT_BACKGROUND,
    backgroundTop: '#060708',
    ink: '#aeb6c2',
    accent: '#ff6a3d',
    lighting: {
      sun: sunDir(-52, 50),
      sunTan: 0.075,
      sunColor: [1.62, 1.5, 1.34],
      sky: [0.115, 0.128, 0.148],
      side: [0.062, 0.07, 0.084],
      counter: 1.9,
      bounce: [0.05, 0.05, 0.052],
      ground: [0.03, 0.0315, 0.035],
      heart: [0.62, 0.56, 0.48],
      dust: [0.36, 0.36, 0.36],
      pool: [0.5, 3.6],
      gloss: 2.6,
      grid: 0.13,
      strip: 5,
      bloom: 0.11,
    },
  },
};

/** Scene radiance of the void colours: the tone curve maps them back to the exact page colour at exposure 1. */
export function voidRadiance(theme: Theme): { low: Rgb; high: Rgb } {
  return { low: toneMapInverse(hexToLinear(theme.background)), high: toneMapInverse(hexToLinear(theme.backgroundTop)) };
}
