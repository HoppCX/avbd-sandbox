// Colour science shared by the renderer and the UI: transfer functions, the tone curve and its inverse, palettes and ramps.

import type { ColorMode } from './types.ts';

export type Rgb = [number, number, number];

export const srgbToLinear = (x: number): number => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
export const linearToSrgb = (x: number): number => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

export function hexToLinear(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [srgbToLinear((n >> 16) / 255), srgbToLinear(((n >> 8) & 255) / 255), srgbToLinear((n & 255) / 255)];
}

const COMPRESS_FROM = 0.76;
const DESATURATE = 0.15;

/**
 * The shoulder of the Khronos PBR Neutral curve: identity up to 0.76, then a smooth roll-off that desaturates only the
 * highlights. Pigments keep the colour their author chose, which is what a matte studio plate needs. The original's small
 * black offset is left out; it compensates for a specular floor and would push these mattes towards poster colours.
 */
export function toneMap(c: Rgb): Rgb {
  const peak = Math.max(...c);
  if (peak <= COMPRESS_FROM) return [...c];
  const d = 1 - COMPRESS_FROM;
  const newPeak = 1 - (d * d) / (peak + d - COMPRESS_FROM);
  const g = 1 - 1 / (DESATURATE * (peak - newPeak) + 1);
  return c.map((k) => ((k * newPeak) / peak) * (1 - g) + newPeak * g) as Rgb;
}

/** Scene radiance that comes out of the tone curve as exactly `c`. Lets the void match the page colour to the last bit. */
export function toneMapInverse(c: Rgb): Rgb {
  const peak = Math.max(...c);
  if (peak <= COMPRESS_FROM) return [...c];
  const d = 1 - COMPRESS_FROM;
  const oldPeak = (d * d) / (1 - peak) - d + COMPRESS_FROM;
  const inv = DESATURATE * (oldPeak - peak) + 1;
  return c.map((k) => ((k + (1 / inv - 1) * peak) * inv * oldPeak) / peak) as Rgb;
}

/**
 * Solver colour classes. Sixteen pigments chosen by maximising the smallest OKLab distance between any two of them under normal,
 * deuteranopic and protanopic vision together; neighbouring classes also differ in lightness.
 */
export const SOLVER_PALETTE: readonly string[] = [
  '#359ab5', '#f2b869', '#a84d66', '#9fd1b6', '#4b519a', '#b77d2c', '#babff3', '#6a6f1a',
  '#7b386b', '#50ba94', '#9b9aee', '#724c35', '#2c778c', '#aea750', '#6872c0', '#799574',
];
/** Bodies solved in the Jacobi overflow bucket stand apart from every colour class. */
export const JACOBI_HEX = '#d8342b';
/** Bodies the solver never moves. */
export const NEUTRAL_HEX = '#b9b3a8';

export function solverColor(index: number): string {
  if (index < 0) return NEUTRAL_HEX;
  if (index === 31) return JACOBI_HEX;
  return SOLVER_PALETTE[index % SOLVER_PALETTE.length]!;
}

export interface Ramp {
  /** Evenly spaced sRGB stops, low to high. Lightness is monotone in OKLab so order survives greyscale and colour blindness. */
  stops: readonly string[];
  label: string;
  /** Tick labels at the given positions 0..1, for the legend. */
  ticks: readonly { at: number; label: string }[];
}

export const RAMP_STOPS = 6;

// The normalisations below are repeated in wgsl/palette.wgsl (rampPosition).
const speedAt = (v: number): number => 1 - Math.exp(-v / 5);

/** Loads and errors differ by powers of ten from scene to scene, so their ramps cover the span that a scene has (scale.ts), in these units. */
export type Fitted = 'load' | 'error';
export type Span = readonly [number, number];
/** A span and what it is a span of. Read as one of the other mode it would be nonsense. */
export interface Fit { mode: Fitted; span: Span }
export const MEASURE: Readonly<Record<Fitted, (value: number) => number>> = { load: (w) => Math.log2(1 + w), error: (m) => Math.log10(Math.max(m, 1e-9)) };
/** What a ramp covers before anything is known about the scene. */
export const FULL_SPAN: Readonly<Record<Fitted, Span>> = { load: [0, 7], error: [-5, -1] };

const metres = (m: number): string => (m >= 0.9995 ? `${+m.toPrecision(3)} m` : m >= 0.000995 ? `${+(m * 1000).toPrecision(3)} mm` : `${+(m * 1e6).toPrecision(3)} µm`);

/** Round numbers along the ramp, few enough to read. */
export function ticksFor(mode: Fitted, [from, to]: Span): Ramp['ticks'] {
  const at = (value: number): number => (MEASURE[mode](value) - from) / (to - from);
  const series = (steps: readonly number[]): Ramp['ticks'] => Array.from({ length: 16 }, (_, i) => i - 8)
    .flatMap((power) => steps.map((s) => +(s * 10 ** power).toPrecision(3)))
    .filter((v) => (mode === 'error' || v >= 1) && at(v) > -1e-6 && at(v) < 1 + 1e-6)
    .map((v) => ({ at: Math.min(1, Math.max(0, at(v))), label: mode === 'error' ? metres(v) : v.toLocaleString('en') }));
  const tens = (to - from) / (mode === 'error' ? 1 : Math.log2(10)); // powers of ten covered
  const ticks = series(tens > 2.2 ? [1] : tens > 1.2 ? [1, 3] : tens > 0.8 ? [1, 2, 5] : [1, 1.5, 2, 3, 5, 7]);
  return mode === 'load' && from === 0 ? [{ at: 0, label: '0' }, ...ticks] : ticks;
}

export const RAMPS: Readonly<Record<'speed' | 'load' | 'error', Ramp>> = {
  speed: {
    label: 'Speed (m/s)',
    stops: ['#2b3a67', '#2f6690', '#3a9295', '#74b98c', '#c8d482', '#fff0a8'],
    ticks: [0, 1, 3, 6, 12].map((v) => ({ at: speedAt(v), label: String(v) })),
  },
  load: {
    label: 'Load (multiples of own weight)',
    stops: ['#f0e6cf', '#eec48a', '#e2925b', '#c75c46', '#94323f', '#521a38'],
    ticks: ticksFor('load', FULL_SPAN.load),
  },
  error: {
    label: 'Constraint error',
    stops: ['#e6ece4', '#b9d3d2', '#8fb0c9', '#7d84bd', '#7e4f9d', '#6b1a5e'],
    ticks: ticksFor('error', FULL_SPAN.error),
  },
};

/** CSS gradient for a legend, or null for modes without a ramp. */
export function rampGradient(mode: ColorMode): string | null {
  return mode === 'speed' || mode === 'load' || mode === 'error' ? `linear-gradient(90deg, ${RAMPS[mode].stops.join(', ')})` : null;
}

/** Uniform layout: 32 class colours, then speed, load and error ramps with RAMP_STOPS entries each. */
export function packPalette(): Float32Array<ArrayBuffer> {
  const hexes = Array.from({ length: 32 }, (_, i) => solverColor(i));
  for (const mode of ['speed', 'load', 'error'] as const) hexes.push(...RAMPS[mode].stops);
  hexes.push(NEUTRAL_HEX);
  const out = new Float32Array(hexes.length * 4);
  hexes.forEach((h, i) => out.set(hexToLinear(h), i * 4));
  return out;
}
