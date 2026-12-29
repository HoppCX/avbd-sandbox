import { useComputed, useSignal, useSignalEffect } from '@preact/signals';
import type { JSX } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { OFFERS, PLAIN_VBD, readingLines, rivalOf, type Rival, type RivalKind, type SideName } from '../app/compare.ts';
import { useUi } from './context.ts';
import { Choices, NumberField, Slider, type Choice } from './controls.tsx';
import { Icon } from './icons.tsx';
import { narrow, sideways } from './media.ts';
import { PARAMS } from './params.tsx';

/** One press of an arrow key moves the divider by this share of the window, with Shift by the second. */
const STEP = 0.02, STRIDE = 0.1;

const KINDS: readonly Choice<RivalKind>[] = [
  { value: 'method', label: 'Method' }, { value: 'iterations', label: 'Iterations' },
  { value: 'alpha', label: <i>α</i>, name: 'Alpha' }, { value: 'beta', label: <i>β</i>, name: 'Beta' },
];

/** What stands along the upper edge of the page. The titles go below it where they would meet. */
const BLOCKS = '.masthead, .caption-body:not(.is-folded), .inspector:not(.is-open) .tabs';
/** Pixels between the titles and everything else, and between a title and the line. */
const CLEAR = 10, GAP = 14;

/** Puts the titles back to back at the divider, but never off the page or over the inspector. */
function placeTitles(root: HTMLElement | null, at: number): void {
  const titles = root?.querySelector<HTMLElement>('.compare-titles');
  if (!root || !titles) return;
  const [left, right] = [...titles.children].map((el) => (el as HTMLElement).offsetWidth + GAP + CLEAR) as [number, number];
  const end = (!narrow.value && document.querySelector('.inspector.is-open')?.getBoundingClientRect().left) || window.innerWidth;
  // On its side a phone has no height to give away, but room next to the masthead.
  const start = sideways.value ? document.querySelector('.masthead')?.getBoundingClientRect().right ?? 0 : 0;
  const x = Math.max(start + left, Math.min(end - right, at * window.innerWidth));
  const met = [...document.querySelectorAll(BLOCKS)].map((el) => el.getBoundingClientRect()).filter((r) => r.right > x - left && r.left < x + right);
  root.style.setProperty('--middle', `${x}px`);
  titles.style.top = met.length > 0 ? `${Math.round(Math.max(...met.map((r) => r.bottom)) + CLEAR)}px` : '';
}

/** The switch under the caption: divides the picture and puts it together again. */
export function CompareOffer(): JSX.Element | null {
  const { state, actions } = useUi();
  const offer = state.scene.value ? OFFERS[state.scene.value.id] : undefined;
  if (state.lab.value || state.exercise.value) return null;
  const on = state.compare.value !== null;
  return (
    <div class="compare-offer">
      <button type="button" class="link" aria-keyshortcuts="Y" onClick={() => actions.compare(on ? null : offer?.rival ?? PLAIN_VBD)}>
        <Icon name="compare" size={18} /> {on ? 'Stop comparing' : offer && offer.rival.by !== 'method' ? 'Compare two settings' : 'Compare with plain VBD'} <kbd>Y</kbd>
      </button>
      {!on && offer && <p class="aside">{offer.fate}</p>}
    </div>
  );
}

/** The divider between two worlds, and what the two are. */
export function CompareView(): JSX.Element | null {
  const { state } = useUi();
  const compare = state.compare.value;
  return compare && !state.lab.value ? <Divider names={compare.names} rival={compare.rival} /> : null;
}

function Divider({ names, rival }: { names: readonly [SideName, SideName]; rival: Rival }): JSX.Element {
  const { state, actions } = useUi();
  const root = useRef<HTMLDivElement>(null), knob = useRef<HTMLDivElement>(null);
  const open = useSignal(false);
  const [left, right] = names;

  // Every pointer move comes through here, so the elements are moved without rendering them again.
  useSignalEffect(() => {
    const at = state.divider.value, percent = Math.round(at * 100);
    root.current?.style.setProperty('--at', String(at));
    placeTitles(root.current, at);
    knob.current?.setAttribute('aria-valuenow', String(percent));
    knob.current?.setAttribute('aria-valuetext', `${percent} % ${left.method}, ${100 - percent} % ${right.method}`);
  });
  useLayoutEffect(() => {
    // The caption opens and closes, numbers get longer, and the window turns.
    const observer = new ResizeObserver(() => placeTitles(root.current, state.divider.value));
    for (const el of document.querySelectorAll('.masthead, .inspector, .compare-side')) observer.observe(el);
    observer.observe(document.documentElement);
    return () => observer.disconnect();
  }, [state.ui.visible.value, state.ui.inspector.value, state.ui.captionOpen.value]);

  const drag = (e: PointerEvent): void => {
    if (e.button !== 0 || !(e.currentTarget instanceof HTMLElement)) return;
    e.preventDefault();
    const el = e.currentTarget, offset = e.clientX - state.divider.value * window.innerWidth;
    el.setPointerCapture(e.pointerId);
    el.classList.add('is-held');
    const move = (m: PointerEvent): void => { if (m.pointerId === e.pointerId) actions.moveDivider((m.clientX - offset) / window.innerWidth); };
    const end = (m: PointerEvent): void => {
      if (m.pointerId !== e.pointerId) return;
      el.classList.remove('is-held');
      el.removeEventListener('pointermove', move);
      for (const type of ['pointerup', 'pointercancel'] as const) el.removeEventListener(type, end);
    };
    el.addEventListener('pointermove', move);
    for (const type of ['pointerup', 'pointercancel'] as const) el.addEventListener(type, end);
    knob.current?.focus({ preventScroll: true });
  };

  const press = (e: KeyboardEvent): void => {
    const at = state.divider.value, step = e.shiftKey ? STRIDE : STEP;
    const to = ({ ArrowLeft: at - step, ArrowDown: at - step, ArrowRight: at + step, ArrowUp: at + step, PageDown: at - STRIDE, PageUp: at + STRIDE, Home: 0, End: 1 } as Record<string, number>)[e.key];
    if (to === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    actions.moveDivider(to);
  };

  // The line lies over the canvas, where a wheel moves the camera.
  const wheel = (e: WheelEvent): void => void document.querySelector('canvas')?.dispatchEvent(new WheelEvent('wheel', e));

  return (
    <div class={`compare${state.recording.value === null ? '' : ' is-filmed'}`} ref={root} role="group" aria-label="Comparison">
      <div class="compare-line" onPointerDown={drag} onDblClick={() => actions.moveDivider(null)} onWheel={wheel} aria-hidden="true" />
      <div class="compare-titles">
        <p class="compare-side"><Name name={left} /><Lines side={0} /></p>
        <div class="compare-side">
          <button type="button" class="compare-choose" aria-expanded={open.value} onClick={() => void (open.value = !open.value)}>
            <Name name={right} /><Icon name={open.value ? 'up' : 'down'} size={16} />
          </button>
          <Lines side={1} />
          {open.value && <Opponent rival={rival} onClose={() => void (open.value = false)} />}
        </div>
      </div>
      <div
        class="compare-knob" ref={knob} role="slider" tabIndex={0} aria-label={`Divider between ${left.method} on the left and ${right.method} on the right`}
        aria-valuemin={0} aria-valuemax={100} aria-orientation="horizontal"
        onPointerDown={drag} onKeyDown={press} onDblClick={() => actions.moveDivider(null)}
      >
        <svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><path d="m14.5 14-6 6 6 6M25.5 14l6 6-6 6" /></svg>
      </div>
    </div>
  );
}

/** Only our own subject is set in bold, as in the figures of the Lab. */
const Name = ({ name }: { name: SideName }): JSX.Element =>
  <span class="compare-name">{name.method === 'AVBD' ? <b>{name.method}</b> : name.method}, <i>{name.detail}</i></span>;

function Lines({ side }: { side: 0 | 1 }): JSX.Element {
  const { readings } = useUi().state;
  const lines = useComputed(() => readingLines(readings.value)[side].join('\n'));
  return <span class="compare-lines">{lines}</span>;
}

/** What the right side does differently. */
function Opponent({ rival, onClose }: { rival: Rival; onClose(): void }): JSX.Element {
  const { state, actions } = useUi();
  const info = rival.by === 'method' ? null : PARAMS.find((p) => p.id === rival.by)!;
  const slip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The button that opened it closes it by itself.
    const away = (e: PointerEvent): void => { if (!(e.target instanceof Element && e.target.closest('.compare-side')?.contains(slip.current))) onClose(); };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, []);
  const set = (value: number): void => { if (rival.by !== 'method') actions.compare({ by: rival.by, value }); };
  return (
    <div class="compare-slip slip" ref={slip} role="group" aria-label="What the right side does differently" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <h3>The right side differs in</h3>
      <Choices label="The right side differs in" value={rival.by} choices={KINDS} onChange={(by) => actions.compare(rivalOf(by, state.params.value))} />
      {info && rival.by !== 'method' && (
        <div class="field">
          <span class="field-name">{info.name}</span>
          <Slider label={info.name} value={rival.value} scale={info.scale} mark={info.read(state.params.value)} onChange={set} />
          <NumberField label={info.name} value={rival.value} scale={info.scale} onChange={set} />
        </div>
      )}
      <p class="aside">Both sides start again from the same moment. What you do to one happens to both.</p>
      <div class="compare-foot">
        <button type="button" class="link" onClick={() => actions.compare(null)}>Stop comparing</button>
        <button type="button" class="link" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
