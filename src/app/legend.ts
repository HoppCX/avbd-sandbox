import type { ColorMode } from '../render/types.ts';
import { JACOBI_HEX, RAMPS, solverColor, ticksFor, type Span } from '../render/color.ts';
import type { ColorLegend } from './state.ts';

/** What the colours in the picture mean. `colors` is the number of solver colours in use, `span` what a ramp for load or error covers in this scene. */
export function legendFor(mode: ColorMode, colors: number, jacobiBodies: number, span: Span | null = null): ColorLegend | null {
  if (mode === 'material') return null;
  if (mode === 'solver-color') {
    const items = Array.from({ length: Math.min(31, colors) }, (_, i) => ({ color: solverColor(i), label: String(i + 1) }));
    if (jacobiBodies > 0) items.push({ color: JACOBI_HEX, label: 'left over' });
    return { kind: 'swatches', title: 'Bodies of one colour are solved together', items };
  }
  const { label, stops, ticks } = RAMPS[mode];
  return { kind: 'ramp', title: label, stops, ticks: span && mode !== 'speed' ? ticksFor(mode, span) : ticks };
}
