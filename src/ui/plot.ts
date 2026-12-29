// A small canvas line plot in the manner of a journal figure: open axes, ticks pointing out, hairline grid, few labels.
// The arithmetic (ticks, ranges, decimation) is separate from the drawing so that it can be tested in Node.
import { formatValue } from './format.ts';
import type { PlotInks } from './palette.ts';

export interface PlotSeries {
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  count: number;
  color: string;
  width?: number;
  /** For the same quantity in another world. */
  dashed?: boolean;
}

export interface PlotSpec {
  /** CSS pixels. */
  width: number;
  height: number;
  series: readonly PlotSeries[];
  yScale: 'linear' | 'log';
  /** Multiplies y before labelling: 1000 for metres shown as millimetres. */
  yFactor: number;
  xRange: readonly [number, number];
  /** Fixed y axis, in raw y units. Curves are cut off where they leave it. Default: whatever the data needs. */
  yRange?: readonly [number, number];
  /** Smallest top of a linear axis, in raw y units, so that noise around zero stays flat. */
  yFloor?: number;
  xUnit: string;
  /** Draw x tick labels; stacked plots label only the last. */
  xLabels: boolean;
  /** Pixel position of the crosshair within the canvas, or null. */
  cursor: number | null;
}

/** Round tick positions (1, 2 or 5 times a power of ten) covering [min, max], about `count` of them. */
export function niceTicks(min: number, max: number, count: number): number[] {
  if (!(max > min) || !Number.isFinite(max - min)) return [min];
  const raw = (max - min) / Math.max(1, count);
  const decade = 10 ** Math.floor(Math.log10(raw));
  const step = decade * ([1, 2, 5, 10].find((m) => m * decade >= raw * (1 - 1e-9)) ?? 10);
  const ticks: number[] = [];
  for (let i = Math.ceil(min / step - 1e-9); i * step <= max + step * 1e-9; i++) ticks.push(Number((i * step).toPrecision(12)));
  return ticks;
}

/** Powers of ten in [min, max], thinned to at most `count`. */
export function logTicks(min: number, max: number, count: number): number[] {
  const lo = Math.ceil(Math.log10(min) - 1e-9);
  const hi = Math.floor(Math.log10(max) + 1e-9);
  const stride = Math.max(1, Math.ceil((hi - lo + 1) / Math.max(1, count)));
  const ticks: number[] = [];
  for (let e = lo; e <= hi; e += stride) ticks.push(10 ** e);
  return ticks;
}

/** Range of y over all series. Linear axes start at zero; log axes span whole decades and ignore values that are not positive. */
export function yRange(series: readonly PlotSeries[], scale: 'linear' | 'log', floor = 0): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series) {
    for (let i = 0; i < s.count; i++) {
      const v = s.y[i]!;
      if (!Number.isFinite(v) || (scale === 'log' && v <= 0)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  if (scale === 'log') {
    if (hi < lo) return [1e-6, 1];
    const top = Math.ceil(Math.log10(hi) + 1e-9);
    // More than six decades below the peak is rounding noise.
    const bottom = Math.max(Math.floor(Math.log10(lo) - 1e-9), top - 6);
    return [10 ** bottom, 10 ** Math.max(top, bottom + 1)];
  }
  const low = Math.min(0, lo);
  let high = Math.max(hi, floor);
  if (!(high > low)) high = low + (floor || 1);
  // Head-room to the next tick, so the curve never touches the top of the frame.
  const step = niceTicks(0, high - low, 4)[1] ?? high - low;
  return [low < 0 ? Math.floor(low / step) * step : 0, Math.ceil(high / step - 1e-9) * step];
}

/** Index of the sample whose x is nearest to `x`; x must ascend. -1 when there are none. */
export function nearestSample(xs: ArrayLike<number>, count: number, x: number): number {
  if (count === 0) return -1;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && x - xs[lo - 1]! < xs[lo]! - x ? lo - 1 : lo;
}

/** Value of a series at a given x, or its latest value when x is null. */
export function sampleAt(xs: ArrayLike<number>, ys: ArrayLike<number>, count: number, x: number | null): number {
  return ys[x === null ? count - 1 : nearestSample(xs, count, x)] ?? NaN;
}

/**
 * Curves that agree would hide each other. For each series: how many earlier ones it lies on, and how many share the spot in all. Two
 * series count as one curve if `same` holds for the values of most samples.
 */
export function stacks(series: readonly PlotSeries[], same: (a: number, b: number) => boolean): { place: number; of: number }[] {
  const first: number[] = [];
  series.forEach((s, j) => {
    const step = Math.max(1, Math.floor(s.count / 64));
    const under = series.slice(0, j).findIndex((other, i) => {
      if (first[i] !== i || other.count === 0) return false;
      let hits = 0, tries = 0;
      for (let k = 0; k < s.count; k += step, tries++) if (same(s.y[k]!, sampleAt(other.x, other.y, other.count, s.x[k]!))) hits++;
      return tries > 0 && hits >= 0.7 * tries;
    });
    first.push(under < 0 ? j : under);
  });
  return first.map((f, j) => ({ place: first.slice(0, j).filter((g) => g === f).length, of: first.filter((g) => g === f).length }));
}

/** Length of the strokes in which curves that coincide take turns, CSS pixels. */
const TURN = 8;
const DASH = [5, 3];
const FONT = '12px "Libertinus Sans", sans-serif';
/** Room for tick labels. The left margin is fixed so that stacked plots share one vertical axis line. */
export const PLOT_MARGIN = { left: 38, right: 10, top: 8, bottom: 21 } as const;

/** Draws the plot and returns the x value under the cursor, if there is one. */
export function drawPlot(canvas: HTMLCanvasElement, spec: PlotSpec, inks: PlotInks): number | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = Math.round(spec.width * dpr);
  const h = Math.round(spec.height * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, spec.width, spec.height);

  const left = PLOT_MARGIN.left;
  const right = spec.width - PLOT_MARGIN.right;
  const top = PLOT_MARGIN.top;
  const bottom = spec.height - (spec.xLabels ? PLOT_MARGIN.bottom : 6);
  const [x0, x1] = spec.xRange;
  const [y0, y1] = spec.yRange ?? yRange(spec.series, spec.yScale, spec.yFloor);
  const log = spec.yScale === 'log';
  const px = (x: number) => left + ((x - x0) / (x1 - x0 || 1)) * (right - left);
  const py = log
    ? (y: number) => bottom - (Math.log(y / y0) / Math.log(y1 / y0)) * (bottom - top)
    : (y: number) => bottom - ((y - y0) / (y1 - y0)) * (bottom - top);
  /** Hairlines fall on whole device pixels. */
  const snap = (v: number) => (Math.round(v * dpr) + 0.5) / dpr;

  ctx.font = FONT;
  ctx.lineWidth = 1 / dpr;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  const yTicks = log ? logTicks(y0, y1, Math.max(2, Math.floor((bottom - top) / 22))) : niceTicks(y0, y1, Math.max(2, Math.floor((bottom - top) / 28)));
  for (const tick of yTicks) {
    const y = snap(py(tick));
    if (tick !== y0) line(ctx, inks.rule, left, y, right, y);
    line(ctx, inks.muted, left - 4, y, left, y);
    ctx.fillStyle = inks.muted;
    ctx.fillText(formatValue(tick * spec.yFactor), left - 7, Math.min(Math.max(y, 6), bottom));
  }
  line(ctx, inks.muted, snap(left), top, snap(left), bottom);
  line(ctx, inks.muted, left, snap(bottom), right, snap(bottom));

  const xTicks = niceTicks(x0, x1, Math.max(2, Math.floor((right - left) / 64)));
  ctx.textBaseline = 'alphabetic';
  for (const tick of xTicks) {
    const x = snap(px(tick));
    line(ctx, inks.muted, x, bottom, x, bottom + 4);
    if (!spec.xLabels) continue;
    const isLast = tick === xTicks[xTicks.length - 1];
    const text = isLast && spec.xUnit ? `${formatValue(tick)} ${spec.xUnit}` : formatValue(tick);
    const half = ctx.measureText(text).width / 2;
    ctx.textAlign = 'center';
    ctx.fillStyle = inks.muted;
    ctx.fillText(text, Math.min(x, spec.width - half - 1), spec.height - 3);
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top - 2, right - left + 2, bottom - top + 4);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const height = (v: number): number => (log ? py(Math.max(v, y0)) : py(v));
  const stacked = stacks(spec.series, (a, b) => Math.abs(height(a) - height(b)) < 1.5);
  for (const [index, s] of spec.series.entries()) {
    const { place, of } = stacked[index]!;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width ?? 1.75;
    ctx.lineCap = place > 0 || s.dashed ? 'butt' : 'round';
    ctx.setLineDash(place > 0 ? [TURN, TURN * (of - 1)] : s.dashed ? DASH : []);
    ctx.lineDashOffset = -place * TURN;
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i < s.count; i++) {
      const v = s.y[i]!;
      if (!Number.isFinite(v)) {
        pen = false;
        continue;
      }
      const x = px(s.x[i]!);
      const y = height(v);
      if (pen) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      pen = true;
    }
    ctx.stroke();
  }
  ctx.restore();

  if (spec.cursor === null || spec.cursor < left - 6 || spec.cursor > right + 6) return null;
  const x = x0 + ((Math.min(Math.max(spec.cursor, left), right) - left) / (right - left)) * (x1 - x0);
  line(ctx, inks.muted, snap(px(x)), top, snap(px(x)), bottom);
  for (const s of spec.series) {
    const i = nearestSample(s.x, s.count, x);
    const v = s.y[i];
    if (v === undefined || !Number.isFinite(v) || v > y1 || (!log && v < y0)) continue;
    ctx.beginPath();
    ctx.arc(px(s.x[i]!), height(v), 4, 0, Math.PI * 2);
    ctx.fillStyle = s.color;
    ctx.strokeStyle = inks.surface;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fill();
  }
  return x;
}

function line(ctx: CanvasRenderingContext2D, color: string, x0: number, y0: number, x1: number, y1: number): void {
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}
