import '@fontsource/libertinus-serif/latin-400.css';
import '@fontsource/libertinus-serif/latin-400-italic.css';
import '@fontsource/libertinus-serif/latin-700.css';
import '@fontsource/libertinus-serif/latin-700-italic.css';
import '@fontsource/libertinus-sans/latin-400.css';
import '@fontsource/libertinus-sans/latin-700.css';
import '@fontsource/libertinus-mono/latin-400.css';
import './styles/tokens.css';
import './styles/controls.css';
import './styles/layout.css';
import './styles/panels.css';
import './styles/pages.css';
import './styles/touch.css';
import './styles/small.css';

import { effect } from '@preact/signals';
import { render, type JSX } from 'preact';
import type { AppActions, AppState } from '../app/state.ts';
import { Colophon, ReturnView } from './Colophon.tsx';
import { installCaption } from './caption.ts';
import { UiProvider, useUi } from './context.ts';
import { DrivePad } from './DrivePad.tsx';
import { Inspector } from './Inspector.tsx';
import { Instruments } from './Instruments.tsx';
import { LabLabels } from './Lab.tsx';
import { Masthead } from './Masthead.tsx';
import { coarsePointer, narrow } from './media.ts';
import { PlateIndex } from './PlateIndex.tsx';
import { AboutSheet, HelpSheet } from './Sheets.tsx';
import { installShortcuts } from './shortcuts.ts';
import { TOOLS, Transport } from './Transport.tsx';
import { Failed, Unsupported } from './Unsupported.tsx';
import { endWelcome, isFirstVisit, Welcome } from './Welcome.tsx';

function App(): JSX.Element {
  const { state, actions } = useUi();
  const status = state.status.value;
  if (status.kind === 'unsupported') return <Unsupported reason={status.reason} />;
  if (status.kind === 'failed') return <Failed reason={status.reason} onRestart={() => actions.restart()} />;
  const overlay = state.ui.overlay.value;
  const running = status.kind === 'running';
  /** On a small screen, a panel leaves no room for anything else that floats. */
  const sheet = narrow.value && (state.ui.inspector.value !== null || state.ui.instrumentsOpen.value || state.ui.toolOptionsOpen.value);
  return (
    <>
      <div class={`plate${state.ui.visible.value ? '' : ' is-bare'}`}>
        <LabLabels />
        {state.ui.visible.value && (
          <>
            <Masthead />
            {running && (
              <>
                <Instruments />
                <Inspector />
                <Transport />
                {!narrow.value && <Colophon />}
                {narrow.value && !sheet && <ReturnView named />}
                {state.sceneKeys.value.length > 0 && coarsePointer.value && !sheet && <DrivePad />}
              </>
            )}
          </>
        )}
        <Aim />
      </div>
      <NoticeLine />
      {overlay === 'plates' && <PlateIndex />}
      {overlay === 'help' && <HelpSheet />}
      {overlay === 'about' && <AboutSheet />}
    </>
  );
}

function NoticeLine(): JSX.Element {
  const notice = useUi().state.notice.value;
  return <div class="notice" role="status">{notice ? <p key={notice.text} class={`slip is-${notice.tone}`}>{notice.text}</p> : <Welcome />}</div>;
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
      const timer = setTimeout(() => void (state.notice.value = null), notice.tone === 'warning' ? 8000 : 4000);
      return () => clearTimeout(timer);
    }),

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

  ui.welcome.value = isFirstVisit();
  let strokes = 0;
  // Working in the scene puts the tool's options away. By the third stroke nobody needs to be told how it goes, and where the line covers much of
  // the scene, the first one is enough.
  const closeSlip = (e: PointerEvent) => {
    if (!(e.target instanceof Node) || root.contains(e.target)) return;
    ui.toolOptionsOpen.value = false;
    if (++strokes === (narrow.peek() ? 1 : 3)) endWelcome(ui);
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
