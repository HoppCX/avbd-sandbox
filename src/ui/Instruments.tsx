import type { ComponentChildren, JSX } from 'preact';
import { signal, useSignal, type Signal } from '@preact/signals';
import { useMemo, useRef } from 'preact/hooks';
import { HISTORY_SERIES, type HistorySeries, type StatsHistory } from '../app/state.ts';
import { useUi } from './context.ts';
import { Check, IconButton, Swatch } from './controls.tsx';
import { energyUnit, formatCount, formatMs, formatValue, gpuTotals, lengthUnit, type Unit } from './format.ts';
import { LabPanel } from './Lab.tsx';
import { useLinger } from './linger.ts';
import { narrow } from './media.ts';
import { SheetGrip, useSheet } from './sheet.tsx';
import { PLOT_INKS, SERIES_COLORS } from './palette.ts';
import { drawPlot, sampleAt, type PlotSeries } from './plot.ts';
import { usePlot } from './usePlot.ts';

interface SeriesInfo {
  name: string;
  color: string;
  strip: StripId;
}
type StripId = 'length' | 'energy' | 'time';

const SERIES: Readonly<Record<HistorySeries, SeriesInfo>> = {
  jointError: { name: 'Joint error', color: SERIES_COLORS[0], strip: 'length' },
  penetration: { name: 'Penetration', color: SERIES_COLORS[1], strip: 'length' },
  kineticEnergy: { name: 'Kinetic energy', color: SERIES_COLORS[2], strip: 'energy' },
  gpuMs: { name: 'GPU time', color: SERIES_COLORS[4], strip: 'time' },
};

/** Quantities with different units get their own strip above a shared time axis, never a second y axis. */
const STRIPS: Readonly<Record<StripId, { title: string; unit(max: number): Unit; floor: number }>> = {
  length: { title: 'Constraint error', unit: lengthUnit, floor: 1e-4 },
  energy: { title: 'Kinetic energy', unit: energyUnit, floor: 0.01 },
  time: { title: 'GPU time', unit: () => ({ factor: 1, label: 'ms' }), floor: 0.5 },
};
const STRIP_ORDER: readonly StripId[] = ['length', 'energy', 'time'];

/** Which series the large plot shows. Kept outside the component so that closing the panel does not forget it. */
const chosen = signal<Readonly<Record<HistorySeries, boolean>>>({ jointError: true, penetration: true, kineticEnergy: true, gpuMs: true });

export function Instruments(): JSX.Element | null {
  const { state } = useUi();
  const small = narrow.value;
  const [lingering, leaving] = useLinger(state.ui.instrumentsOpen.value || null);
  // In a large window the small panel takes over at once.
  const open = state.ui.instrumentsOpen.value || (small && lingering !== null);
  const measured = useRef(false);
  const sheet = useSheet<HTMLElement>(open, () => void (state.ui.instrumentsOpen.value = false));
  if (small && !open) return null;
  const toggle = () => void (state.ui.instrumentsOpen.value = !open);
  const lab = state.lab.value;
  // Zeros say nothing. From the first measured tick on they stay, also from scene to scene.
  if (state.stats.value.tick > 0) measured.current = true;
  // A figure is about its curve, and so is a comparison. Otherwise one line will do until somebody asks for more.
  if (!open && !lab && !state.compare.value) return <Metrics blank={!measured.current} onOpen={toggle} />;
  return (
    <section class={`instruments slip${open ? ' is-open' : ''}${lab ? ' is-lab' : ''}${leaving && small ? ' is-leaving' : ''}${open || measured.current ? '' : ' is-blank'}`} aria-label="Measurements" ref={sheet}>
      <SheetGrip />
      <IconButton class="corner" icon={small ? 'close' : open ? 'shrink' : 'expand'} label={open ? 'Smaller' : 'Larger'} shortcut={small ? undefined : 'M'} expanded={open} onClick={toggle} />
      {open && <Readouts />}
      <div class="scroll">
        {lab ? <LabPanel model={lab} tall={open} /> : open ? <Recorder /> : <CompactStrip />}
      </div>
    </section>
  );
}

const Full = (): JSX.Element => <p class="warning" role="alert">A GPU buffer is full, so some contacts are being skipped. Try fewer bodies.</p>;

/** What is being solved and how fast, in one line. */
function Metrics({ blank, onOpen }: { blank: boolean; onOpen(): void }): JSX.Element {
  const { state } = useUi(), { tick, bodies, contacts, gpu, overflow } = state.stats.value, ms = gpuTotals(gpu), fps = Math.round(state.fps.value);
  const count = (n: number): string => (tick > 0 ? formatCount(n) : '\u2013');
  return (
    <div class={`instruments is-line${blank ? ' is-blank' : ''}`}>
      {overflow && <Full />}
      <button type="button" class="metrics tip-above" aria-label="Measurements" aria-expanded={false} aria-keyshortcuts="M" onClick={onOpen}>
        <span><b>{count(bodies)}</b> bodies</span>
        <span><b>{count(contacts)}</b> contacts</span>
        {ms && <span><b>{formatMs(ms.solver)}</b> ms</span>}
        {fps > 0 && <span class="is-last"><b>{fps}</b> fps</span>}
        <span class="tip" aria-hidden="true">Measurements<kbd>M</kbd></span>
      </button>
    </div>
  );
}

function Readouts(): JSX.Element {
  const { state } = useUi();
  const stats = state.stats.value;
  const ms = gpuTotals(stats.gpu);
  /** Between two scenes there is nothing to count. */
  const count = (n: number): string => (stats.tick > 0 ? formatCount(n) : '\u2013');
  const cells: readonly (readonly [string, string, string?])[] = [
    ['bodies', count(stats.bodies)],
    ['contacts', count(stats.contacts)],
    ...(stats.cpuMs === undefined ? [['colours', count(stats.colors)] as const] : []),
    ['fps', state.fps.value > 0 ? String(Math.round(state.fps.value)) : '\u2013'],
    stats.cpuMs !== undefined ? ['solver ms', formatMs(stats.cpuMs), 'Processor time per step, all solvers together'] : ['solver ms', ms ? formatMs(ms.solver) : '\u2013', ms ? `${formatMs(ms.total)} ms with collision detection` : 'This browser does not expose GPU timestamps'],
  ];
  return (
    <>
      <dl class="readouts sheet-hold">
        {cells.map(([name, value, title]) => (
          <div key={name} title={title}><dt>{name}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {stats.overflow && <Full />}
    </>
  );
}

/** Two worlds side by side are told apart by the kind of line, so there is room for one quantity only: the one that their titles give. */
function CompactStrip(): JSX.Element | null {
  const { state } = useUi();
  const names = state.compare.value?.names;
  if (!names) return null;
  const series: HistorySeries = state.readings.value.kind === 'joints' ? 'jointError' : 'penetration';
  const { color } = SERIES[series], sameMethod = names[0].method === names[1].method;
  const aside = (
    <ul class="key">
      <li><Swatch color={color} />{sameMethod ? names[0].detail.replace(' iterations', '') : names[0].method}</li>
      <li><Swatch color={color} dashed />{sameMethod ? names[1].detail : names[1].method}</li>
    </ul>
  );
  return <Strip strip="length" series={[series]} height={92} xLabels aside={aside} />;
}

/** Reads the ring buffer into arrays that are reused from one redraw to the next. */
class Samples {
  readonly x: Float32Array;
  readonly y: Float32Array;
  count = 0;
  constructor(readonly name: HistorySeries, capacity: number) {
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
  }
  load(history: StatsHistory): void {
    this.count = history.read(this.name, this.x, this.y);
  }
  toSeries(dashed = false): PlotSeries {
    return { x: this.x, y: this.y, count: this.count, color: SERIES[this.name].color, dashed };
  }
}

function Strip({ strip, series, height, xLabels, log = false, cursor, at, aside }: {
  strip: StripId; series: readonly HistorySeries[]; height: number; xLabels: boolean; log?: boolean; cursor?: Signal<number | null>;
  /** Receives the time under the cursor. */
  at?: Signal<number | null>; aside?: ComponentChildren;
}): JSX.Element {
  const { state } = useUi();
  const unitLabel = useRef<HTMLSpanElement>(null);
  const key = series.join();
  const samples = useMemo(() => series.map((s) => new Samples(s, state.history.capacity)), [key]);
  const compared = state.compare.value !== null;
  const others = useMemo(() => (compared ? series.map((s) => new Samples(s, state.rivalHistory.capacity)) : []), [key, compared]);
  const settings = useSignal({ log });
  if (settings.peek().log !== log) settings.value = { log };
  const info = STRIPS[strip];

  const canvas = usePlot((el, width) => {
    let max = 0;
    for (const s of samples) s.load(state.history);
    for (const s of others) s.load(state.rivalHistory);
    for (const s of [...samples, ...others]) for (let i = 0; i < s.count; i++) if (s.y[i]! > max) max = s.y[i]!;
    const first = samples[0]!;
    const start = first.count ? first.x[0]! : 0;
    const end = first.count ? first.x[first.count - 1]! : 0;
    const unit = info.unit(Math.max(max, info.floor));
    // Writing the same text again would make the page lay itself out for every curve.
    if (unitLabel.current && unitLabel.current.textContent !== unit.label) unitLabel.current.textContent = unit.label;
    const time = drawPlot(el, {
      width, height, series: [...samples.map((s) => s.toSeries()), ...others.map((s) => s.toSeries(true))], yScale: log ? 'log' : 'linear', yFactor: unit.factor, yFloor: info.floor,
      // At least two seconds, so that a fresh plot does not open with a wildly stretched axis.
      xRange: [start, Math.max(end, start + 2)], xUnit: 's', xLabels, cursor: cursor?.value ?? null,
    }, PLOT_INKS[state.view.value.theme]);
    if (at) at.value = time;
  }, state.history.version, [state.view, settings, ...(cursor ? [cursor] : [])]);

  return (
    <figure class="strip">
      <figcaption><span>{info.title}, <span ref={unitLabel} /></span>{aside}</figcaption>
      <canvas
        ref={canvas} style={{ height: `${height}px` }} role="img" aria-label={`${info.title} over the last seconds`}
        onPointerMove={cursor && ((e) => void (cursor.value = e.offsetX))} onPointerLeave={cursor && (() => void (cursor.value = null))}
      />
    </figure>
  );
}

/** The large plot: any of the four series, one strip per unit, a shared crosshair, and the data as a file. */
function Recorder(): JSX.Element {
  const { state } = useUi();
  const cursor = useSignal<number | null>(null);
  const at = useSignal<number | null>(null);
  const log = useSignal(false);
  const on = chosen.value;
  const strips = STRIP_ORDER.map((id) => ({ id, series: HISTORY_SERIES.filter((s) => SERIES[s].strip === id && on[s]) })).filter((s) => s.series.length > 0);
  // As tall as fits between the title and the dock.
  const height = Math.round(Math.min(120, Math.max(56, (window.innerHeight - 645) / Math.max(1, strips.length))));
  return (
    <>
      <div class="recorder-key">
        {HISTORY_SERIES.map((s) => (
          <Check key={s} label={SERIES[s].name} checked={on[s]} onChange={(v) => void (chosen.value = { ...on, [s]: v })}>
            <Swatch color={SERIES[s].color} />
            <SeriesValue series={s} at={at} />
          </Check>
        ))}
      </div>
      {strips.map((s, i) => (
        <Strip key={`${s.id}:${s.series.join()}`} strip={s.id} series={s.series} height={height + (i === strips.length - 1 ? 16 : 0)} xLabels={i === strips.length - 1} log={log.value && s.id !== 'time'} cursor={cursor} at={i === 0 ? at : undefined} />
      ))}
      {strips.length === 0 && <p class="aside">Choose something to plot.</p>}
      <div class="recorder-foot">
        <Check label="Logarithmic" checked={log.value} onChange={(v) => void (log.value = v)} />
        <button type="button" class="link" onClick={() => saveCsv(state.history, state.scene.value?.id ?? 'scene')}>Save as CSV</button>
      </div>
    </>
  );
}

/** The value under the crosshair; without one, the peak over the plotted window, which is the number worth quoting. */
function SeriesValue({ series, at }: { series: HistorySeries; at: Signal<number | null> }): JSX.Element {
  const { state } = useUi();
  // Follow the readouts' slower rhythm rather than every sample.
  void state.stats.value;
  const buffer = useMemo(() => new Samples(series, state.history.capacity), [series]);
  buffer.load(state.history);
  let peak = -Infinity;
  for (let i = 0; i < buffer.count; i++) if (buffer.y[i]! > peak) peak = buffer.y[i]!;
  const value = at.value === null ? peak : sampleAt(buffer.x, buffer.y, buffer.count, at.value);
  if (!Number.isFinite(value)) return <span class="series-value">–</span>;
  const unit = STRIPS[SERIES[series].strip].unit(peak);
  return <span class="series-value">{at.value === null && 'peak '}{formatValue(value * unit.factor)} {unit.label}</span>;
}

function saveCsv(history: StatsHistory, name: string): void {
  const columns = HISTORY_SERIES.map((s) => {
    const samples = new Samples(s, history.capacity);
    samples.load(history);
    return samples;
  });
  const rows = ['time_s,joint_error_m,penetration_m,kinetic_energy_J,gpu_ms'];
  const first = columns[0]!;
  for (let i = 0; i < first.count; i++) rows.push([first.x[i]!, ...columns.map((c) => c.y[i]!)].map((v) => (Number.isFinite(v) ? String(v) : '')).join(','));
  const url = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `avbd-${name}.csv`;
  link.click();
  // The download has its own reference by the next task.
  setTimeout(() => URL.revokeObjectURL(url));
}
