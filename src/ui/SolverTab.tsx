import type { ComponentChildren, JSX } from 'preact';
import { useSignal } from '@preact/signals';
import type { SceneOption, SolverParams } from '../scene/types.ts';
import { pinnedParams } from '../app/state.ts';
import { useUi } from './context.ts';
import { Check, Choices, NumberField, Slider } from './controls.tsx';
import { formatCount, formatValue } from './format.ts';
import { Tex } from './math.tsx';
import { linearScale, logScale, type Scale } from './scales.ts';
import { METHOD_NOTES, PARAMS, ParamSymbol, SWITCHES, type ParamInfo } from './params.tsx';

const optionScale = (o: SceneOption): Scale =>
  o.scale === 'log' ? logScale(o.min, o.max, { integer: Number.isInteger(o.step) }) : linearScale(o.min, o.max, o.step);

interface HoverHandlers {
  onPointerEnter(): void;
  onPointerDown(): void;
  onFocusIn(): void;
}

export function SolverTab(): JSX.Element {
  const { state, actions } = useUi();
  const params = state.params.value;
  const plate = state.plateParams.value;
  const options = state.scene.value?.options ?? [];
  /** Id of the parameter the footnote explains. */
  const topic = useSignal<string>('method');
  const about = (id: string): HoverHandlers => {
    const choose = () => void (topic.value = id);
    return { onPointerEnter: choose, onPointerDown: choose, onFocusIn: choose };
  };

  /** What the variants of a Lab figure differ in is not for the sliders to change. */
  const pinned = pinnedParams(state), methods = state.lab.value?.methods;
  const free = (p: ParamInfo): boolean => !pinned.includes(p.write(p.read(params), params)[0]);
  const applies = (p: ParamInfo): boolean => !p.only || (pinned.includes('method') ? methods?.includes(p.only) ?? true : p.only === params.method);
  const visible = PARAMS.filter((p) => applies(p) && free(p));
  const switches = SWITCHES.filter((s) => !pinned.includes(s.key));
  const changed = visible.some((p) => p.read(params) !== p.read(plate)) || switches.some((s) => params[s.key] !== plate[s.key]) || params.method !== plate.method;

  return (
    <>
      <div class="scroll">
        {options.length > 0 && (
          <section class="section">
            <h3>This plate</h3>
            {options.map((o) => {
              const value = state.options.value[o.id] ?? o.value;
              const scale = optionScale(o);
              const format = Number.isInteger(o.step) ? formatCount : formatValue;
              const set = (v: number) => actions.setOption(o.id, v);
              return (
                <div class="param is-option" key={o.id}>
                  <span class="param-name">{o.label}</span>
                  <NumberField label={o.label} value={value} scale={scale} format={format} onChange={set} />
                  <Slider label={o.label} value={value} scale={scale} format={format} mark={o.value} onChange={set} />
                  {state.sizedOption.value === o.id && <p class="aside">Chosen for this graphics card.</p>}
                </div>
              );
            })}
          </section>
        )}

        <section class="section">
          <div class="method" {...about('method')}>
            <h3>Method</h3>
            {pinned.includes('method') ? <span class="ref">{state.exercise.value ? 'given' : 'set by each variant'}</span> : <Choices
              label="Method" value={params.method} choices={[{ value: 'avbd', label: <b>AVBD</b>, name: 'AVBD' }, { value: 'vbd', label: 'VBD' }]}
              onChange={(m) => actions.setParam('method', m)}
            />}
          </div>
          {visible.map((p) => <ParamRow key={p.id} info={p} about={about(p.id)} />)}
          <div class="switches">
            {switches.map((s) => (
              <div key={s.key} {...about(s.key)}>
                <Check label={s.name} checked={params[s.key]} onChange={(v) => actions.setParam(s.key, v)}>
                  <span class="ref">{s.ref}</span>
                </Check>
              </div>
            ))}
          </div>
          <button type="button" class="link reset-params" disabled={!changed} onClick={() => actions.resetParams()}>
            {changed ? 'Return to this plate\u2019s values' : 'All values as this plate sets them'}
          </button>
          {visible.some((p) => departs(p, plate)) && <p class="aside departures"><b>†</b> not as in the paper</p>}
        </section>
      </div>
      <Footnote topic={topic.value} />
    </>
  );
}

/** Whether the plate itself, not the person, sets something else than the paper. */
const departs = (p: ParamInfo, plate: Readonly<SolverParams>): boolean => p.paper !== undefined && Math.abs(p.read(plate) - p.paper) > 1e-9;

function ParamRow({ info, about }: { info: ParamInfo; about: HoverHandlers }): JSX.Element {
  const { state, actions } = useUi();
  const params = state.params.value;
  const value = info.read(params);
  const plate = info.read(state.plateParams.value);
  const set = (v: number) => {
    const [key, next] = info.write(v, state.params.value);
    actions.setParam(key, next);
  };
  return (
    <div class={`param${value !== plate ? ' is-changed' : ''}`} {...about}>
      <span class="param-symbol"><ParamSymbol info={info} /></span>
      <span class="param-name">{info.name}{departs(info, state.plateParams.value) && <sup title={`${formatValue(info.paper!)} in the paper`}>†</sup>}</span>
      <NumberField label={info.name} value={value} scale={info.scale} onChange={set} unit={info.unit} />
      <span class="ref">{info.ref}</span>
      <Slider label={info.name} value={value} scale={info.scale} mark={plate} describedBy={`about-${info.id}`} onChange={set} />
      <span class="visually-hidden" id={`about-${info.id}`}>{info.explanation}</span>
    </div>
  );
}

/** Explains whatever the pointer or the keyboard is on, below the short rule that sets off footnotes in print. */
function Footnote({ topic }: { topic: string }): JSX.Element {
  const { method } = useUi().state.params.value;
  const param = PARAMS.find((p) => p.id === topic);
  const option = SWITCHES.find((s) => s.key === topic);
  const methodNote = METHOD_NOTES[method];
  const note: { title: ComponentChildren; explanation: string; equation: ComponentChildren; ref: string } =
    param ? { title: param.name, ...param } : option ? { title: option.name, ...option } : { title: method.toUpperCase(), ref: method === 'avbd' ? '(8)' : '(7)', ...methodNote };
  const numbered = note.ref.startsWith('(');
  return (
    <div class="footnote" aria-hidden="true">
      <div class="equation"><Tex>{note.equation}</Tex><span class="ref">{numbered && note.ref}</span></div>
      <p><b>{note.title}.</b> {note.explanation}</p>
    </div>
  );
}
