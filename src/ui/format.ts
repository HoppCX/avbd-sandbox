// Numbers as text. Everything the readouts print goes through here, so that units and precision stay consistent.
import { exerciseNumber } from '../exercises/list.ts';
import type { GpuPhase, SimStats } from '../sim/types.ts';
import { padNames, type PadFamily } from '../app/gamepad.ts';
import { STICKS } from '../app/levers.ts';
import type { Controls, Lever, SceneDef } from '../scene/types.ts';

const MINUS = '\u2212';
const grouped = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/** 12345 -> "12,345" */
export const formatCount = (n: number): string => grouped.format(n);

/** Three significant figures, with a true minus sign and an exponent only when the plain form would be unreadable. */
export function formatValue(v: number): string {
  if (!Number.isFinite(v)) return v > 0 ? '\u221e' : '\u2013';
  if (v === 0) return '0';
  const a = Math.abs(v);
  let text: string;
  if (a >= 1e6 || a < 1e-3) {
    const [mantissa, exponent] = a.toExponential(2).split('e') as [string, string];
    text = `${trimZeros(mantissa)}e${exponent.replace('+', '').replace('-', MINUS)}`;
  } else if (a >= 1000) text = grouped.format(a);
  else text = trimZeros(a.toPrecision(a >= 100 ? 4 : 3));
  return (v < 0 ? MINUS : '') + text;
}

const trimZeros = (s: string) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);

export interface Unit {
  /** Multiply an SI value by this. */
  factor: number;
  label: string;
}

/** The metric prefix that puts the largest value of a set in 1..1000. */
export function lengthUnit(maxMetres: number): Unit {
  if (maxMetres >= 1) return { factor: 1, label: 'm' };
  if (maxMetres >= 1e-3) return { factor: 1e3, label: 'mm' };
  return { factor: 1e6, label: '\u00b5m' };
}

export function energyUnit(maxJoules: number): Unit {
  if (maxJoules >= 1e6) return { factor: 1e-6, label: 'MJ' };
  if (maxJoules >= 1e3) return { factor: 1e-3, label: 'kJ' };
  return { factor: 1, label: 'J' };
}

/** 0.0123 -> "12.3 mm" */
export function formatLength(metres: number): string {
  if (metres === 0) return '0 mm';
  const unit = lengthUnit(Math.abs(metres));
  return `${formatValue(metres * unit.factor)} ${unit.label}`;
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '\u2013';
  return ms >= 100 ? ms.toFixed(0) : ms >= 10 ? ms.toFixed(1) : ms.toFixed(2);
}

/** Decimal units, as file managers of today count. */
export const formatBytes = (n: number): string => (n < 1000 ? `${n} bytes` : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} kB`);

export const formatClock = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const COLLISION_PHASES: readonly GpuPhase[] = ['broadphase', 'narrowphase'];

/** Solver time without collision detection, and the total, the two figures the paper quotes for every scene. */
export function gpuTotals(gpu: SimStats['gpu']): { solver: number; total: number } | null {
  if (!gpu) return null;
  let solver = 0;
  let total = 0;
  for (const [phase, ms] of Object.entries(gpu) as [GpuPhase, number][]) {
    total += ms;
    if (!COLLISION_PHASES.includes(phase)) solver += ms;
  }
  return { solver, total };
}

/** "Fig. 6" for reproductions, "Plate 3" for scenes of our own, numbered in catalogue order. */
export function figureLabel(def: SceneDef, catalog: readonly SceneDef[]): string {
  if (def.figure) return def.figure;
  if (def.category === 'exercises') return `Exercise ${exerciseNumber(def.id)}`;
  const own = catalog.filter((d) => !d.figure && d.category !== 'exercises');
  return `Plate ${own.findIndex((d) => d.id === def.id) + 1}`;
}

/** (a), (b), ... */
export const subLabel = (index: number): string => `(${String.fromCharCode(97 + index)})`;

/** Largest 1-2-5 length that fits in maxPixels, for the scale bar. */
export function scaleBar(pixelsPerMetre: number, maxPixels: number): { pixels: number; label: string } | null {
  if (!(pixelsPerMetre > 0) || !Number.isFinite(pixelsPerMetre)) return null;
  const longest = maxPixels / pixelsPerMetre;
  const decade = 10 ** Math.floor(Math.log10(longest));
  const metres = [5, 2, 1].map((m) => m * decade).find((m) => m <= longest * (1 + 1e-9)) ?? decade;
  const [factor, unit] = metres >= 1000 ? [1e-3, 'km'] : metres >= 1 ? [1, 'm'] : metres >= 0.01 ? [100, 'cm'] : [1000, 'mm'];
  return { pixels: metres * pixelsPerMetre, label: `${formatValue(Number((metres * factor).toPrecision(3)))} ${unit}` };
}

/** A scene's hint for who steers it with the pads and the button of DrivePad.tsx: hints name the keys. */
export function touchHint(hint: string, { left, right, action = 'Act' }: Controls = {}): string {
  const both = left !== undefined && right !== undefined;
  const words = (keys: string): string => {
    const way = /^W and S$|up|down/i.test(keys) ? 'up and down' : /^A and D$|left|right/i.test(keys) ? 'left and right' : 'all directions';
    return both ? `${way} on the ${/^[WA]\b/.test(keys) ? 'left' : 'right'}` : way;
  };
  return hint
    .replace(/\b(?:the )?space bar\b|\bSpace\b/gi, (key) => (key === 'space' ? key : action))
    .replace(/\bW,? A,? S(?: and|,)? D\b|\bW and S\b|\bA and D\b|\b(?:the )?(?:(?:up and down|left and right) )?arrow(?: key)?s\b|\b(?:the )?arrows? (?:up and (?:arrow )?down|left and (?:arrow )?right)\b/gi, (keys, at: number, text: string) => {
      const said = words(keys);
      return at === 0 || /[.!?] $/.test(text.slice(0, at)) ? said[0]!.toUpperCase() + said.slice(1) : said;
    });
}

/** What the keys or the sticks of a gamepad do, for screen readers: "W and S: Trolley, out and in". */
export function spoken(controls: Controls, device: 'keys' | PadFamily): string[] {
  const names = device === 'keys' ? null : padNames(device);
  const say = (how: string, { label, ends }: Lever): string => `${how}: ${label}, ${ends[1]} and ${ends[0]}`;
  const lines = STICKS.flatMap((stick) => {
    const levers = controls[stick], keys = stick === 'left' ? ['W and S', 'D and A'] : ['Up and down arrow', 'Right and left arrow'];
    return [levers?.y && say(names ? `${stick === 'left' ? 'Left' : 'Right'} stick up and down` : keys[0]!, levers.y), levers?.x && say(names ? `${stick === 'left' ? 'Left' : 'Right'} stick right and left` : keys[1]!, levers.x)];
  });
  const { action, triggers } = controls, lever = triggers && controls[triggers]?.y;
  if (names && lever) lines.push(say(`${names.triggers[1]} and ${names.triggers[0]}`, lever));
  if (action) lines.push(`${names ? (names.action === '\u2715' ? 'Cross' : names.action) : 'Space'}: ${action}`);
  return lines.filter((line) => line !== undefined);
}
