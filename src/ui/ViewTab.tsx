import type { JSX } from 'preact';
import type { ColorMode, Quality, ViewSettings } from '../render/types.ts';
import { effectiveView, type ColorLegend } from '../app/state.ts';
import { CaptureButtons } from './Colophon.tsx';
import { useUi } from './context.ts';
import { Check, Choices, NumberField, Slider, type Choice } from './controls.tsx';
import { narrow } from './media.ts';
import { linearScale, logScale } from './scales.ts';
import { setTheme } from './theme.ts';

type Toggle = { [K in keyof ViewSettings]: ViewSettings[K] extends boolean ? K : never }[keyof ViewSettings];

const QUALITY: readonly [Toggle, string][] = [['shadows', 'Shadows'], ['ambientOcclusion', 'Ambient occlusion'], ['antialias', 'Antialiasing'], ['bloom', 'Bloom'], ['particles', 'Dust and sparks']];
const OVERLAYS: readonly [Toggle, string][] = [['overlayContacts', 'Contact points and forces'], ['overlayJoints', 'Joint frames'], ['overlayBvh', 'Bounding volume tree']];
const COLOUR_MODES: readonly Choice<ColorMode>[] = [
  { value: 'material', label: 'Material' },
  { value: 'solver-color', label: 'Solver colour' },
  { value: 'speed', label: 'Speed' },
  { value: 'load', label: 'Load' },
  { value: 'error', label: 'Error' },
];
const COLOUR_NOTES: Readonly<Record<ColorMode, string>> = {
  material: 'Bodies as they are.',
  'solver-color': 'Bodies of one colour touch nothing of the same colour, so the GPU solves them all at once.',
  speed: 'How fast each body moves.',
  load: 'Contact and joint force on each body, as a multiple of its own weight.',
  error: 'How far each body\u2019s worst constraint is from being satisfied.',
};
const RENDER_SCALE = linearScale(0.5, 2, 0.05);
const EXPOSURE = logScale(0.25, 4);

export function ViewTab(): JSX.Element {
  const { state, actions } = useUi();
  const view = effectiveView(state);
  /** The solvers of a figure run on the processor and have none of this. */
  const lab = state.lab.value !== null, twins = state.compare.value !== null;
  const toggles = (list: readonly [Toggle, string][]) => list.map(([key, label]) => (
    <Check key={key} label={label} checked={view[key]} disabled={lab && (key === 'overlayContacts' || key === 'overlayBvh')} onChange={(v) => actions.setView(key, v)} />
  ));
  return (
    <div class="scroll">
      <section class="section">
        <div class="setting">
          <h3>Theme</h3>
          <Choices label="Theme" value={view.theme} choices={[{ value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }]} onChange={(v) => setTheme(actions, v)} />
        </div>
        <div class="setting">
          <h3>Lighting</h3>
          <Choices label="Lighting" value={view.lighting} choices={[{ value: 'raster', label: 'Raster' }, { value: 'traced', label: 'Ray traced', disabled: lab || twins }]} onChange={(v) => actions.setView('lighting', v)} />
        </div>
        <p class="aside">
          {lab ? 'Figures with several solvers run on the processor, so there is no collision tree on the GPU to trace rays through.'
            : twins ? 'Rays go through one world at a time. They are back when the comparison ends.' : view.lighting === 'traced'
            ? 'Sun shadows and ambient occlusion follow rays through the solver\u2019s own collision tree, as in the paper. Slower.'
            : 'Shadow map and screen-space occlusion. Fast on any GPU.'}
        </p>
      </section>

      <section class="section">
        <h3>Colour by</h3>
        <Choices label="Colour by" value={view.colorMode} choices={COLOUR_MODES.map((c) => ({ ...c, disabled: lab && c.value === 'solver-color' }))} onChange={(v) => actions.setView('colorMode', v)} />
        <p class="aside">{COLOUR_NOTES[view.colorMode]}</p>
        {view.colorMode !== 'material' && state.legend.value && <Legend legend={state.legend.value} />}
      </section>

      <section class="section">
        <h3>Draw over the scene</h3>
        <div class="checks">{toggles(OVERLAYS)}</div>
      </section>

      <section class="section">
        <h3>Picture</h3>
        <div class="checks is-pairs">{toggles(QUALITY)}</div>
        <Check label="Keep it smooth" checked={state.adaptive.value} onChange={(v) => void (state.adaptive.value = v)} />
        <p class="aside">{smoothness(state.adaptive.value, state.quality.value)}</p>
        <div class="field">
          <span class="field-name">Resolution</span>
          <Slider label="Resolution" value={view.renderScale} scale={RENDER_SCALE} mark={1} onChange={(v) => actions.setView('renderScale', v)} />
          <NumberField label="Resolution" value={view.renderScale} scale={RENDER_SCALE} unit="×" onChange={(v) => actions.setView('renderScale', v)} />
        </div>
        <div class="field">
          <span class="field-name">Exposure</span>
          <Slider label="Exposure" value={view.exposure} scale={EXPOSURE} mark={1} onChange={(v) => actions.setView('exposure', v)} />
          <NumberField label="Exposure" value={view.exposure} scale={EXPOSURE} unit="×" onChange={(v) => actions.setView('exposure', v)} />
        </div>
        <button type="button" class="link" onClick={() => actions.resetCamera()}>Return the view</button>
      </section>

      {narrow.value && (
        <section class="section">
          <h3>Take it with you</h3>
          <CaptureButtons />
        </section>
      )}
    </div>
  );
}

function smoothness(adaptive: boolean, quality: Readonly<Quality>): string {
  if (!adaptive) return 'Everything as set above, however long a picture takes.';
  if (quality.scale < 1) return `Drawn at ${Math.round(100 * quality.scale)} % of the resolution at the moment, so that pictures come on time. What you set by hand stays.`;
  if (quality.shadows < 1 || quality.occlusion < 1) return 'Shadows take fewer samples at the moment, so that pictures come on time.';
  return 'Nothing had to be given up. Where the graphics card falls behind, resolution goes down in small steps.';
}

function Legend({ legend }: { legend: ColorLegend }): JSX.Element {
  if (legend.kind === 'swatches') {
    return (
      <ul class="legend-swatches" aria-label={legend.title}>
        {legend.items.map((item) => <li key={item.label}><span class="swatch" style={{ background: item.color }} />{item.label}</li>)}
      </ul>
    );
  }
  return (
    <figure class="legend-ramp">
      <figcaption>{legend.title}</figcaption>
      <div class="ramp" style={{ background: `linear-gradient(90deg, ${legend.stops.join(', ')})` }} />
      <div class="ramp-ticks">{legend.ticks.map((t) => <span key={t.label} style={{ '--at': t.at }}>{t.label}</span>)}</div>
    </figure>
  );
}
