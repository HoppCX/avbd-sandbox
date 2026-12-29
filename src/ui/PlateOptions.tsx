import type { JSX } from 'preact';
import type { SceneOption } from '../scene/types.ts';
import { useUi } from './context.ts';
import { NumberField, Slider } from './controls.tsx';
import { formatCount, formatValue } from './format.ts';
import { linearScale, logScale, type Scale } from './scales.ts';
import { WordField } from './WordField.tsx';

const optionScale = (o: SceneOption): Scale =>
  o.scale === 'log' ? logScale(o.min, o.max, { integer: Number.isInteger(o.step) }) : linearScale(o.min, o.max, o.step);

/** The few things that a plate lets one change, as sliders, and words as text. */
export function PlateOptions(): JSX.Element {
  const { state, actions } = useUi();
  return (
    <>
      {state.scene.value?.options?.map((o) => {
        const value = state.options.value[o.id] ?? o.value;
        const set = (v: number) => actions.setOption(o.id, v);
        if (o.kind === 'word') return <WordField key={o.id} label={o.label} value={value} onChange={set} />;
        const scale = optionScale(o);
        const format = Number.isInteger(o.step) ? formatCount : formatValue;
        return (
          <div class="param is-option" key={o.id}>
            <span class="param-name">{o.label}</span>
            <NumberField label={o.label} value={value} scale={scale} format={format} onChange={set} />
            <Slider label={o.label} value={value} scale={scale} format={format} mark={o.value} onChange={set} />
            {state.sizedOption.value === o.id && <p class="aside">Chosen for this graphics card.</p>}
          </div>
        );
      })}
    </>
  );
}
