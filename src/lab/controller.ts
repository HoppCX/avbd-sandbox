// Runs a figure from start to end and keeps what the interface shows of it: curves, sub-captions, quoted numbers.
import type { LabAnchor, LabModel, LabPlot, LabSeries } from '../app/state.ts';
import type { CameraState } from '../render/types.ts';
import type { CameraDesc, SolverParams } from '../scene/types.ts';
import type { LabClient } from './client.ts';
import { cameraState, fitFigure, onScreen, underBoxes, union, type Insets, type LabelSpot, type Rect, type Viewport } from './framing.ts';
import type { BuiltFigure } from './merge.ts';
import { formatMetric, sameMetric, sharedUnit } from './metrics.ts';
import type { FigureDef, MetricDef } from './types.ts';

/** Seconds a looping figure rests on its last picture. */
const PAUSE = 1.5;
/** CSS pixels kept free around a figure. */
const MARGIN = 24;
/** CSS pixels between a variant and its sub-caption, between two captions, and the height of a line of captions. */
const LABEL_GAP = 10;
const LABEL_SPACE = 14;
const LABEL_LINE = 54;
const MAX_LINES = 4;
/** From the top of a caption to the middle of its name, which stands level with a variant beside it. */
const LABEL_LEVEL = 12;
/** Sub-captions move down by up to this much to share one baseline when the variants stand at an angle to the picture. */
const BASELINE_REACH = 120;

/** What one tick of the display clock did: `waiting` for solvers that are too slow, or `resting` at the end of the figure. */
export type Beat = 'moved' | 'waiting' | 'resting' | 'restarted';

/** The quantities a figure needs measured, the plotted one first. */
export function metricsOf(def: FigureDef): MetricDef[] {
  const all = [def.plot?.metric, def.quote?.metric].filter((m) => m !== undefined);
  return all.filter((m, i) => all.findIndex((other) => sameMetric(m, other)) === i);
}

let versions = 0;

/** A curve whose oldest samples make room for new ones. The arrays stay the same, as the interface expects. */
class Curve implements LabSeries {
  readonly x: Float32Array;
  readonly y: Float32Array;
  count = 0;

  constructor(readonly variant: number, private readonly window: number) {
    // Room for a quarter more than is shown, so that the shift below is rare.
    this.x = new Float32Array(Math.ceil(window * 1.25) + 2);
    this.y = new Float32Array(this.x.length);
  }

  push(x: number, y: number): void {
    if (this.count === this.x.length) {
      const drop = this.count - this.window;
      this.x.copyWithin(0, drop);
      this.y.copyWithin(0, drop);
      this.count -= drop;
    }
    this.x[this.count] = x;
    this.y[this.count++] = y;
  }
}

export class LabController {
  readonly model: LabModel;
  /** Changes whenever the curves do, and is never the same for two figures: whoever watches it also notices that another one was loaded. */
  version = ++versions;
  private readonly curves: readonly Curve[];
  /** The tuple behind model.plot.xRange, which scrolls once a figure runs past its end. */
  private readonly range: [number, number];
  private readonly metrics: readonly MetricDef[];
  /** Largest value of each variant's quoted metric so far. */
  private readonly peaks: Float64Array;
  /** Beats spent on the last picture. */
  private rested = 0;
  private touched = false;

  constructor(readonly figure: BuiltFigure, private readonly client: LabClient) {
    const { def, variants } = figure;
    this.metrics = client.metrics;
    this.range = [0, def.duration];
    const samples = Math.ceil(def.duration / Math.min(...variants.map((v) => v.params.dt))) + 1;
    this.curves = def.plot ? variants.map((_, i) => new Curve(i, samples)) : [];
    this.peaks = new Float64Array(variants.length);
    const plot: LabPlot | null = def.plot && {
      title: def.plot.title, xLabel: 'time (s)', yLabel: def.plot.yLabel, yScale: def.plot.yScale, xRange: this.range, series: this.curves,
      ...(def.plot.yRange ? { yRange: def.plot.yRange } : {}),
    };
    this.model = {
      plot, pinned: [...new Set(def.variants.flatMap((v) => Object.keys(v.params) as (keyof SolverParams)[]).concat('method'))], tools: ['grab'],
      variants: def.variants.map((v) => ({ label: v.label, short: v.short, ours: v.ours ?? v.method === 'avbd', color: v.color })),
    };
  }

  /** Simulated seconds shown. */
  get time(): number {
    return this.client.state.reduce((t, s) => Math.max(t, s.time), 0);
  }

  /** Whether the clock has reached the end, give or take the rounding of frames. */
  private get over(): boolean {
    return this.time >= this.figure.def.duration - this.figure.variants[0]!.params.dt / 2;
  }

  /** Moves the figure on by one tick, if it is not over and the solvers are ready. */
  beat(): Beat {
    const { def } = this.figure;
    if (!this.touched && def.end !== 'continue' && this.over) {
      if (def.end === 'hold' || ++this.rested * this.figure.variants[0]!.params.dt < PAUSE) return 'resting';
      this.reset();
      return 'restarted';
    }
    if (!this.client.advance()) return 'waiting';
    this.record();
    return 'moved';
  }

  /** The person has intervened: from now on the figure runs until it is reset. */
  touch(): void {
    this.touched = true;
  }

  /** New parameters at the end of a figure are meant to show their effect; while it runs, they do not disturb its loop. */
  retune(): void {
    if (this.over) this.touch();
  }

  reset(): void {
    this.client.reset();
    for (const c of this.curves) c.count = 0;
    this.peaks.fill(0);
    this.range[0] = 0;
    this.range[1] = this.figure.def.duration;
    this.rested = 0;
    this.touched = false;
    this.version = ++versions;
  }

  private record(): void {
    const { def } = this.figure;
    const time = this.time, factor = def.plot?.yFactor ?? 1;
    this.client.state.forEach((s, i) => {
      // A solver that blew up reports no number, which ends its curve.
      this.curves[i]?.push(time, s.metrics[0]! * factor);
      const quoted = this.quotedValue(i);
      if (quoted > this.peaks[i]!) this.peaks[i] = quoted;
    });
    this.range[1] = Math.max(def.duration, time);
    this.range[0] = this.range[1] - def.duration;
    this.version = ++versions;
  }

  // -------------------------------------------------------------------------------------------------------- quoted numbers

  private quotedValue(variant: number): number {
    const { quote } = this.figure.def;
    return quote ? this.client.state[variant]!.metrics[this.metrics.findIndex((m) => sameMetric(m, quote.metric))]! : NaN;
  }

  /** The figure's telling number for each variant, with its unit: ["0.4 %", "212 %"]. Empty if the figure quotes none. */
  quotes(): string[] {
    const { quote } = this.figure.def;
    if (!quote) return [];
    const values = this.client.state.map((_, i) => (quote.stat === 'max' && this.client.tick > 0 ? this.peaks[i]! : this.quotedValue(i)));
    const unit = sharedUnit(values);
    return this.client.state.map((s, i) => (s.diverged ? 'diverged' : formatMetric(quote.metric, values[i]!, unit)));
  }

  /** "Peak stretch: AVBD 20 at 0.4 %, VBD 5 at 212 %, VBD 2 diverged" */
  summary(): string {
    const { quote } = this.figure.def;
    if (!quote) return '';
    const parts = this.quotes().map((q, i) => `${this.model.variants[i]!.short} ${this.client.state[i]!.diverged ? q : `at ${q}`}`);
    const what = quote.stat === 'max' ? `peak ${quote.noun}` : quote.noun;
    return `${what.charAt(0).toUpperCase()}${what.slice(1)}: ${parts.join(', ')}`;
  }

  /** The line under each sub-caption. */
  private notes(): string[] {
    const { quote } = this.figure.def, what = quote?.stat === 'max' ? `peak ${quote.noun}` : quote?.noun;
    return this.quotes().map((q, i) => (this.client.state[i]!.diverged ? q : `${q} ${what}`));
  }

  // --------------------------------------------------------------------------------------------------------------- view

  /** Camera that shows every variant with its sub-caption, clear of the panels (rectangles in CSS pixels). Without captions it can come closer. */
  frame(port: Viewport, panels: readonly Rect[], captions = true): CameraDesc {
    const boxes = this.figure.variants.map((v) => v.bounds), { camera: view } = this.figure.def;
    const fit = (extra: Insets): CameraDesc => fitFigure(boxes, view, port, panels, extra, this.figure.groundY);
    let extra: Insets = { left: MARGIN, right: MARGIN, top: MARGIN, bottom: MARGIN };
    let camera = fit(extra);
    // Room for what the captions stick out by. A smaller picture brings them closer together, which can take another line, hence the rounds.
    for (let round = 0; captions && round < 5; round++) {
      const over = this.overhang(cameraState(camera), port);
      if (over.left <= extra.left && over.right <= extra.right && over.bottom <= extra.bottom) break;
      extra = { ...extra, left: Math.max(extra.left, over.left), right: Math.max(extra.right, over.right), bottom: Math.max(extra.bottom, over.bottom) };
      camera = fit(extra);
    }
    return camera;
  }

  /** How far the sub-captions reach beyond the variants, with a margin of their own. */
  private overhang(camera: CameraState, port: Viewport): Omit<Insets, 'top'> {
    const seen = onScreen(this.figure.variants.map((v) => v.bounds), camera, port).filter((r) => r !== null);
    const figure = union(seen), widths = this.widths(port), spots = this.spots(camera, port);
    const captions = union(spots.map((s, i) => ({ left: s.x - widths[i]! / 2, right: s.x + widths[i]! / 2, top: s.y, bottom: s.y + LABEL_LINE - LABEL_GAP })));
    return { left: figure.left - captions.left + MARGIN / 2, right: captions.right - figure.right + MARGIN / 2, bottom: captions.bottom - figure.bottom + MARGIN / 2 };
  }

  /** Rough widths of the sub-captions: the serif label with its "(a) ", and the note, which leaves room for the longest number. */
  private widths(port: Viewport): number[] {
    const { quote } = this.figure.def, note = quote ? 6.8 * (quote.noun.length + (quote.stat === 'max' ? 13 : 8)) : 0;
    // In its narrow layout (src/ui/media.ts) the interface shows the short names.
    const small = port.width <= 720 || port.height <= 520;
    return this.model.variants.map((v) => Math.max(26 + 6.8 * (small ? v.short : v.label).length, note));
  }

  /** Lines over which the sub-captions have to be spread so that neighbours on one line do not run into each other. */
  private linesFor(spots: readonly LabelSpot[], widths: readonly number[]): number {
    const collide = (i: number, k: number): boolean => {
      const a = spots[i]!, b = spots[k]!;
      return a.visible && b.visible && Math.abs(a.x - b.x) < (widths[i]! + widths[k]!) / 2 + LABEL_SPACE && Math.abs(a.y - b.y) < LABEL_LINE;
    };
    let lines = 1;
    while (lines < MAX_LINES && spots.some((_, i) => i >= lines && collide(i, i - lines))) lines++;
    return lines;
  }

  /** The middle of the upper edge of every sub-caption. */
  private spots(camera: CameraState, port: Viewport): LabelSpot[] {
    const boxes = this.figure.variants.map((v) => v.bounds), widths = this.widths(port), { captions = 'under' } = this.figure.def;
    const seen = onScreen(boxes, camera, port), figure = union(seen.filter((r) => r !== null));
    if (captions === 'beside') {
      return seen.map((r, i) => (r
        ? { x: figure.left - LABEL_GAP - widths[i]! / 2, y: r.top - LABEL_LEVEL, visible: r.top > 0 && r.top < port.height }
        : { x: 0, y: 0, visible: false }));
    }
    let spots = underBoxes(boxes, camera, port, BASELINE_REACH);
    if (captions === 'row') {
      const { left, right, bottom } = figure, pitch = (right - left) / spots.length;
      spots = spots.map((s, i) => ({ ...s, x: left + (i + 0.5) * pitch, y: bottom }));
    }
    const lines = this.linesFor(spots, widths);
    return spots.map((s, i) => ({ ...s, y: s.y + LABEL_GAP + (i % lines) * LABEL_LINE }));
  }

  /** Where the sub-captions go, with the quoted numbers. */
  anchors(camera: CameraState, port: Viewport): LabAnchor[] {
    const notes = this.notes();
    return this.spots(camera, port).map((s, i) => ({ ...s, ...(notes[i] ? { note: notes[i] } : {}) }));
  }
}
