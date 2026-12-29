import './styles/fonts.css';
import './styles/tokens.css';
import './styles/controls.css';
import './styles/layout.css';
import './styles/panels.css';
import './styles/time.css';
import './styles/pages.css';
import './styles/compare.css';
import './styles/exercise.css';
import './styles/touch.css';
import './styles/small.css';
import './styles/tour.css';
import './styles/steering.css';

import { effect } from '@preact/signals';
import { render, type JSX } from 'preact';
import type { AppActions, AppState } from '../app/state.ts';
import { CompareView } from './Compare.tsx';
import { Colophon, ReturnView } from './Colophon.tsx';
import { installCaption } from './caption.ts';
import { UiProvider, useUi } from './context.ts';
import { DrivePad } from './DrivePad.tsx';
import { installGuide } from './guide.ts';
import { GuideLine } from './GuideLine.tsx';
import { Helm, helmFolded, steers } from './Helm.tsx';
import { Inspector } from './Inspector.tsx';
import { Instruments } from './Instruments.tsx';
import { later } from './later.tsx';
import { useLinger } from './linger.ts';
import { LabLabels } from './Lab.tsx';
import { Masthead } from './Masthead.tsx';
import { coarsePointer, narrow, roomy } from './media.ts';
import { installShortcuts } from './shortcuts.ts';
import { Tag } from './TimeBar.tsx';
import { TOOLS } from './tools.ts';
import { Transport } from './Transport.tsx';

const PlateIndex = later(() => import('./PlateIndex.tsx').then((m) => m.PlateIndex));
const KeepSheet = later(() => import('./Keep.tsx').then((m) => m.KeepSheet));
const HelpSheet = later(() => import('./Sheets.tsx').then((m) => m.HelpSheet));
const AboutSheet = later(() => import('./Sheets.tsx').then((m) => m.AboutSheet));
const ExerciseSlip = later(() => import('./ExerciseSlip.tsx').then((m) => m.ExerciseSlip));
const Bench = later(() => import('./Bench.tsx').then((m) => m.Bench));
const Unsupported = later(() => import('./Unsupported.tsx').then((m) => m.Unsupported));
const TourCaption = later(() => import('./Tour.tsx').then((m) => m.TourCaption));
const TourSlip = later(() => import('./Tour.tsx').then((m) => m.TourSlip));
const Failed = later(() => import('./Unsupported.tsx').then((m) => m.Failed));

export function App(): JSX.Element {
  const { state, actions } = useUi();
  const [overlay, closing] = useLinger(state.ui.overlay.value);
  const status = state.status.value;
  if (status.kind === 'unsupported') return <Unsupported reason={status.reason} />;
  if (status.kind === 'failed') return <Failed reason={status.reason} onRestart={() => actions.restart()} />;
  if (state.bench.value) return <><Bench report={state.bench.value} /><NoticeLine /></>;
  /** On a small screen, a panel leaves no room for anything else that floats. */
  const sheet = narrow.value && (state.ui.inspector.value !== null || state.ui.instrumentsOpen.value || state.ui.toolOptionsOpen.value);
  const controls = state.controls.value;
  /** Whoever takes up a gamepad has no use for pads on the glass, until a finger comes down again. */
  const fingers = coarsePointer.value && state.sceneKeys.value.length > 0 && state.device.value === 'keys';
  return (
    <>
      <div class={`plate${state.ui.visible.value ? '' : ' is-bare'}`}>
        <LabLabels />
        <CompareView />
        {state.ui.visible.value && (
          <>
            <Masthead />
            <Inspector />
            <div class="footer">
              <Instruments />
              <Transport />
              {!narrow.value && <Colophon />}
            </div>
            {state.exercise.value && !sheet && <ExerciseSlip />}
            {narrow.value && !sheet && <ReturnView named />}
            {fingers && !sheet && <DrivePad />}
            {!fingers && !sheet && steers(controls) && <Helm line={narrow.value} />}
          </>
        )}
        {state.tour.value && <TourCaption />}
        <Aim />
        <Tag />
      </div>
      <NoticeLine />
      <div class={`overlay${closing ? ' is-leaving' : ''}`}>
        {overlay === 'plates' && <PlateIndex />}
        {overlay === 'keep' && <KeepSheet />}
        {overlay === 'help' && <HelpSheet />}
        {overlay === 'about' && <AboutSheet />}
      </div>
    </>
  );
}

/** Milliseconds per letter for those who read slowly. */
const READING = 80;

function NoticeLine(): JSX.Element {
  const { notice, bench, tour } = useUi().state, [now, leaving] = useLinger(notice.value);
  if (!now) return <div class="notice" role="status">{!bench.value && (tour.value ? <TourSlip /> : <GuideLine />)}</div>;
  const { text, tone, action } = now;
  const act = (): void => {
    notice.value = null;
    action?.run();
  };
  return (
    <div class="notice" role="status">
      <p key={text} class={`slip is-${tone}${leaving ? ' is-leaving' : ''}`}>{text}{action && <> <button type="button" class="link" onClick={act}>{action.label}</button></>}</p>
    </div>
  );
}

/** The cross at which the Enter key uses the tool, while the keyboard has the canvas. */
function Aim(): JSX.Element | null {
  const { aim, tool } = useUi().state;
  const at = aim.value;
  if (!at) return null;
  return <div class="aim" style={{ left: `${at.x}px`, top: `${at.y}px` }} aria-hidden="true"><i /><span><kbd>Enter</kbd> {TOOLS.find((t) => t.id === tool.value)?.name}</span></div>;
}

/** Mounts the interface over the canvas. Returns the function that takes it down again. */
export function mountUi(root: HTMLElement, state: AppState, actions: AppActions): () => void {
  const { ui } = state;
  const stops = [
    installShortcuts(state, actions),
    installCaption(state),
    installGuide(state),

    effect(() => {
      const { theme } = state.view.value;
      document.documentElement.dataset.theme = theme;
      for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute('content', theme === 'day' ? '#f4f1ea' : '#10172a');
    }),

    effect(() => {
      const def = state.scene.value;
      document.title = def ? `${def.title} \u00b7 AVBD Sandbox` : 'AVBD Sandbox';
    }),

    effect(() => {
      const notice = state.notice.value;
      if (!notice) return;
      const timer = setTimeout(() => void (state.notice.value = null), Math.max(notice.tone === 'warning' || notice.action ? 8000 : 4000, notice.text.length * READING));
      return () => clearTimeout(timer);
    }),

    // The next plate has been asked for: this one steps back.
    effect(() => void document.documentElement.classList.toggle('is-leafing', state.coming.value !== null)),

    // The options of a tool lie where a panel opens, or beside it.
    effect(() => { if (ui.instrumentsOpen.value || (ui.inspector.value && !roomy.value)) ui.toolOptionsOpen.value = false; }),

    // Small screens have room for one sheet: whichever opened last closes the others.
    ...[ui.inspector, ui.instrumentsOpen, ui.toolOptionsOpen].map((opened, _, all) =>
      effect(() => {
        if (!opened.value || !narrow.peek()) return;
        if (all[0] !== opened) ui.inspector.value = null;
        if (all[1] !== opened) ui.instrumentsOpen.value = false;
        if (all[2] !== opened) ui.toolOptionsOpen.value = false;
      })),
  ];

  // Clicking a button would leave the focus on it, and the next press of the space bar would click it again instead of
  // pausing. The mouse therefore does not move the focus to buttons; the keyboard still does.
  const keepFocus = (e: MouseEvent) => {
    if (!(e.target instanceof Element) || !e.target.closest('button') || e.target.closest('dialog')) return;
    e.preventDefault();
    // A number still being typed counts as entered.
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
  };
  root.addEventListener('mousedown', keepFocus);

  // Safari zooms the page with two fingers whatever `touch-action` says, and nothing would bring it back.
  const keepSize = (e: Event) => e.preventDefault();
  document.addEventListener('gesturestart', keepSize);

  ui.helmOpen.value = !helmFolded();
  // Working in the scene puts the tool's options away, except from someone who builds piece by piece and has room for them.
  const closeSlip = (e: PointerEvent) => {
    if (!(e.target instanceof Node) || root.contains(e.target)) return;
    if (narrow.peek() || state.playing.peek() || state.tool.peek() !== 'spawn') ui.toolOptionsOpen.value = false;
  };
  window.addEventListener('pointerdown', closeSlip);

  render(<UiProvider value={{ state, actions }}><App /></UiProvider>, root);

  return () => {
    render(null, root);
    root.removeEventListener('mousedown', keepFocus);
    document.removeEventListener('gesturestart', keepSize);
    window.removeEventListener('pointerdown', closeSlip);
    for (const stop of stops) stop();
  };
}
