import { useSignal, useSignalEffect, type Signal } from '@preact/signals';
import type { JSX } from 'preact';
import { useRef } from 'preact/hooks';
import type { LabModel, LabVariant } from '../app/state.ts';
import { useUi } from './context.ts';
import { Swatch } from './controls.tsx';
import { formatValue, subLabel } from './format.ts';
import { narrow } from './media.ts';
import { PLOT_INKS } from './palette.ts';
import { drawPlot, sampleAt } from './plot.ts';
import { usePlot } from './usePlot.ts';

/** "(a) AVBD, 20 iter." in the paper's setting: bold letter, italic text, our own method bold. */
export function VariantName({ variant, index, short = false }: { variant: LabVariant; index: number; short?: boolean }): JSX.Element {
  const text = short ? variant.short : variant.label;
  // Only the method's name is bold: "AVBD, 20 iterations".
  const split = variant.ours ? /^[\w-]+/.exec(text)?.[0].length ?? 0 : 0;
  return <><b>{subLabel(index)}</b> <i>{split > 0 && <b>{text.slice(0, split)}</b>}{text.slice(split)}</i></>;
}

/** Sub-captions pinned under each variant in the scene. */
export function LabLabels(): JSX.Element | null {
  const { state } = useUi();
  const list = useRef<HTMLUListElement>(null);
  const model = state.lab.value;
  // Runs every frame: moves the elements directly instead of rendering them again.
  useSignalEffect(() => {
    const anchors = state.labAnchors.value;
    const items = list.current?.children;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const el = items[i] as HTMLElement;
      const anchor = anchors[i];
      el.style.visibility = anchor?.visible ? 'visible' : 'hidden';
      if (!anchor) continue;
      el.style.transform = `translate(${anchor.x.toFixed(1)}px, ${anchor.y.toFixed(1)}px) translateX(-50%)`;
      const note = el.lastElementChild!;
      if (note.textContent !== (anchor.note ?? '')) note.textContent = anchor.note ?? '';
    }
  });
  if (!model) return null;
  return (
    <ul class="lab-labels" ref={list} aria-hidden="true">
      {model.variants.map((v, i) => (
        <li key={i}>
          <Swatch color={v.color} />
          {/* Side by side on a phone there is room for the letter only; the key under the plot has the rest. */}
          <span>{narrow.value ? <b>{subLabel(i)}</b> : <VariantName variant={v} index={i} />}</span>
          <span class="lab-note" />
        </li>
      ))}
    </ul>
  );
}

/** Small screens: which letter is which method, in one line under the caption. */
export function LabKeyLine(): JSX.Element | null {
  const model = useUi().state.lab.value;
  if (!model) return null;
  return <ul class="lab-key-line">{model.variants.map((v, i) => <li key={i}><Swatch color={v.color} /><span><VariantName variant={v} index={i} short /></span></li>)}</ul>;
}

/** The figure's plot, with a key that doubles as a table of values. */
export function LabPanel({ model, tall }: { model: LabModel; tall: boolean }): JSX.Element {
  const { state } = useUi();
  const cursor = useSignal<number | null>(null);
  const at = useSignal<number | null>(null);
  void state.labVersion.value;
  const plot = model.plot;
  return (
    <>
      {plot && <LabPlotCanvas key={tall ? 'tall' : 'short'} height={tall ? 260 : 150} cursor={cursor} at={at} />}
      <ul class="lab-key">
        {model.variants.map((v, i) => {
          const series = plot?.series.find((s) => s.variant === i);
          return (
            <li key={i}>
              <Swatch color={v.color} />
              <span class="lab-key-name"><VariantName variant={v} index={i} short={!tall} /></span>
              {series && <span class="lab-key-value">{formatValue(sampleAt(series.x, series.y, series.count, at.value))}</span>}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function LabPlotCanvas({ height, cursor, at }: { height: number; cursor: Signal<number | null>; at: Signal<number | null> }): JSX.Element | null {
  const { state } = useUi();
  const canvas = usePlot((el, width) => {
    const model = state.lab.value;
    if (!model?.plot) return;
    const { plot, variants } = model;
    let end = 0;
    for (const s of plot.series) if (s.count) end = Math.max(end, s.x[s.count - 1]!);
    at.value = drawPlot(el, {
      width, height, yScale: plot.yScale, ...(plot.yRange ? { yRange: plot.yRange } : {}), yFactor: 1, xRange: plot.xRange ?? [0, Math.max(end, 1)], xUnit: '', xLabels: true, cursor: cursor.value,
      series: plot.series.map((s) => ({ x: s.x, y: s.y, count: s.count, color: variants[s.variant]?.color ?? 'gray' })),
    }, PLOT_INKS[state.view.value.theme]);
  }, [state.lab, state.labVersion, state.view, cursor]);
  const plot = state.lab.value?.plot;
  if (!plot) return null;
  return (
    <figure class="strip">
      <figcaption><b>{plot.title}.</b> {plot.yLabel}</figcaption>
      <canvas ref={canvas} style={{ height }} role="img" aria-label={`${plot.title}: ${plot.yLabel} against ${plot.xLabel}`} onPointerMove={(e) => void (cursor.value = e.offsetX)} onPointerLeave={() => void (cursor.value = null)} />
      <span class="x-label">{plot.xLabel}</span>
    </figure>
  );
}
