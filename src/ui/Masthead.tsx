import type { JSX } from 'preact';
import { RecordingButton } from './Colophon.tsx';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { Icon } from './icons.tsx';
import { figureLabel, formatCount, formatMs, gpuTotals } from './format.ts';
import { LabKeyLine } from './Lab.tsx';
import { narrow } from './media.ts';
import { loadNeighbour } from './shortcuts.ts';

/** Captions end with a full stop, whether or not the author of the scene typed one. */
const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** Title block of the plate: name, figure number and caption, set as the journal sets them. */
export function Masthead(): JSX.Element {
  const { state, actions } = useUi();
  const { ui } = state;
  const def = state.scene.value;
  const small = narrow.value;
  const open = ui.captionOpen.value;
  const toggleCaption = () => void (ui.captionOpen.value = !open);

  return (
    <header class="masthead">
      <div class="masthead-name">
        <h1>AVBD Sandbox</h1>
        {small
          ? <MastheadTools />
          : <button type="button" class="link byline" onClick={() => void (ui.overlay.value = 'about')}>After Giles, Diaz and Yuksel, 2025</button>}
        {!small && <a class="link byline" href="./how-it-works.html">How it works</a>}
      </div>
      {def && (
        <div class="caption" key={def.id}>
          <h2>
            <button type="button" class="caption-title" aria-expanded={open} onClick={toggleCaption}>
              <span><b>{sentence(figureLabel(def, state.catalog.value))}</b> <i>{sentence(def.title)}</i></span>
              <Icon name={open ? 'up' : 'down'} size={18} />
            </button>
          </h2>
          {open && (
            <>
              <p class="caption-text">{def.caption}</p>
              {def.hint && <p class="caption-hint">{def.hint}</p>}
            </>
          )}
        </div>
      )}
      {small && <LabKeyLine />}
      <Loading />
      {small
        ? def && <StatusLine />
        : (
          <nav class="masthead-nav" aria-label="Plates">
            <button type="button" class="link" aria-keyshortcuts="P" onClick={() => void (ui.overlay.value = 'plates')}>
              <Icon name="plates" size={18} /> Index of plates <kbd>P</kbd>
            </button>
            <span class="pair">
              <IconButton icon="prev" label="Previous plate" shortcut="[" tip="below" onClick={() => loadNeighbour(state, actions, -1)} />
              <IconButton icon="next" label="Next plate" shortcut="]" tip="below" onClick={() => loadNeighbour(state, actions, 1)} />
            </span>
          </nav>
        )}
    </header>
  );
}

function MastheadTools(): JSX.Element {
  const { ui } = useUi().state;
  return (
    <nav class="masthead-tools" aria-label="Panels">
      <RecordingButton />
      <IconButton icon="plates" label="Index of plates" tip="below" onClick={() => void (ui.overlay.value = 'plates')} />
      <IconButton icon="tune" label="Inspector" tip="below" expanded={ui.inspector.value !== null} onClick={() => void (ui.inspector.value = ui.inspector.value ? null : 'solver')} />
      <IconButton icon="help" label="Help" tip="below" onClick={() => void (ui.overlay.value = 'help')} />
    </nav>
  );
}

function Loading(): JSX.Element | null {
  const { state } = useUi();
  const info = state.status.value.kind === 'starting' ? { label: 'Starting the GPU', progress: null } : state.loading.value;
  if (!info) return null;
  return (
    <div class="loading" role="status">
      <span>{info.label}</span>
      <div class={`loading-rule${info.progress === null ? ' is-open' : ''}`} style={{ '--at': info.progress ?? 0.3 }} />
    </div>
  );
}

/** Small screens: the instruments as one line of text that opens the full panel. */
function StatusLine(): JSX.Element {
  const { state } = useUi();
  const stats = state.stats.value;
  const ms = gpuTotals(stats.gpu);
  return (
    <button type="button" class="status-line" aria-label="Measurements" aria-expanded={state.ui.instrumentsOpen.value} onClick={() => void (state.ui.instrumentsOpen.value = !state.ui.instrumentsOpen.value)}>
      <span><b>{formatCount(stats.bodies)}</b> bodies</span>
      <span><b>{formatCount(stats.contacts)}</b> contacts</span>
      <span><b>{Math.round(state.fps.value)}</b> fps</span>
      {ms && <span><b>{formatMs(ms.solver)}</b> ms</span>}
    </button>
  );
}
