import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect } from 'preact/hooks';
import { findExercise } from '../exercises/list.ts';
import type { SceneDef } from '../scene/types.ts';
import { CompareOffer } from './Compare.tsx';
import { RecordingButton } from './Colophon.tsx';
import { ExerciseLine, ExerciseLinks } from './Exercise.tsx';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { Icon } from './icons.tsx';
import { figureLabel, formatCount, touchHint } from './format.ts';
import { coarsePointer, narrow, sideways } from './media.ts';
import { loadNeighbour, neighbour } from './shortcuts.ts';
import { SoundButton } from './Transport.tsx';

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
  const prepare = (offset: 1 | -1) => {
    const next = neighbour(state, offset);
    if (next) actions.prepareScene(next.id);
  };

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
          <ExerciseLine />
          {!small && open && <CaptionText def={def} />}
          <CompareOffer />
        </div>
      )}
      {small
        ? (
          <div class="masthead-below">
            {def && <div class={`caption-body${open ? '' : ' is-folded'}`} key={def.id} inert={!open}><CaptionText def={def} /></div>}
            <Loading />
          </div>
        )
        : <Loading />}
      {!small && (
          <nav class="masthead-nav" aria-label="Plates">
            <button type="button" class="link" aria-keyshortcuts="P" onClick={() => void (ui.overlay.value = 'plates')}>
              <Icon name="plates" size={18} /> Index of plates <kbd>P</kbd>
            </button>
            {!state.tour.value && <a class="link tour-entry" href="#tour"><Icon name="play" size={18} /> Take the tour</a>}
            <span class="pair">
              <IconButton icon="prev" label="Previous plate" shortcut="[" tip="below" onHover={() => prepare(-1)} onClick={() => loadNeighbour(state, actions, -1)} />
              <IconButton icon="next" label="Next plate" shortcut="]" tip="below" onHover={() => prepare(1)} onClick={() => loadNeighbour(state, actions, 1)} />
            </span>
          </nav>
        )}
    </header>
  );
}

function CaptionText({ def }: { def: SceneDef }): JSX.Element {
  const exercise = findExercise(def.id), text = exercise?.text ?? def.caption;
  const plain = (s: string): string => (coarsePointer.value && def.keys ? touchHint(s) : s), hint = (coarsePointer.value && exercise?.touch) || (def.hint && plain(def.hint));
  return (
    <>
      {/* The goal of an exercise stands above it already. */}
      <p class="caption-text">{exercise ? plain(text) : text}</p>
      {hint && <p class="caption-hint">{hint}</p>}
      <ExerciseLinks scene={def.id} />
    </>
  );
}

function MastheadTools(): JSX.Element {
  const { state } = useUi();
  return (
    <div class="masthead-tools">
      {state.recording.value === null ? <RunningHead /> : <RecordingButton />}
      {sideways.value && document.fullscreenEnabled && <FullScreenButton />}
      <SoundButton tip="below" />
      <IconButton icon="share" label="Save or share" tip="below" onClick={() => void (state.ui.overlay.value = 'keep')} />
      <IconButton icon="help" label="Help" tip="below" onClick={() => void (state.ui.overlay.value = 'help')} />
    </div>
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

/** On its side a phone has no height to give away to an address bar. */
function FullScreenButton(): JSX.Element {
  const full = useSignal(document.fullscreenElement !== null);
  useEffect(() => {
    const look = () => void (full.value = document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', look);
    return () => document.removeEventListener('fullscreenchange', look);
  }, []);
  const toggle = () => void (full.value ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: 'hide' })).catch(() => undefined);
  return <IconButton icon={full.value ? 'shrink' : 'expand'} label={full.value ? 'Leave full screen' : 'Full screen'} tip="below" onClick={toggle} />;
}

/** Small screens: the two numbers that tell the most, as small as a page number. The dock has the way to the rest. */
function RunningHead(): JSX.Element | null {
  const { state } = useUi();
  const { bodies } = state.stats.value;
  if (bodies === 0) return null;
  return <p class="running-head"><span class="running-bodies"><b>{formatCount(bodies)}</b> bodies</span> <span><b>{Math.round(state.fps.value)}</b> fps</span></p>;
}
