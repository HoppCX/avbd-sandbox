import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect } from 'preact/hooks';
import { controlsOf } from '../app/levers.ts';
import { findExercise } from '../exercises/list.ts';
import type { SceneDef } from '../scene/types.ts';
import { toggleCaption } from './caption.ts';
import { RecordingButton } from './Colophon.tsx';
import { CompareOffer } from './Compare.tsx';
import { ExerciseLine, ExerciseLinks } from './Exercise.tsx';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { Icon } from './icons.tsx';
import { figureLabel, formatCount, touchHint } from './format.ts';
import { coarsePointer, narrow, sideways } from './media.ts';
import { PlateOptions } from './PlateOptions.tsx';
import { loadNeighbour, neighbour } from './shortcuts.ts';
import { SoundButton } from './Transport.tsx';

/** Captions end with a full stop, whether or not the author of the scene typed one. */
const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/**
 * Title block of the plate: name, figure number and caption, set as the journal sets them. The way to the other plates stands above the caption, whose
 * length changes, so that the arrows stay under the pointer. What has been asked for is announced at once, whatever is still on the page.
 */
export function Masthead(): JSX.Element {
  const { state } = useUi();
  const def = state.coming.value ?? state.scene.value;
  const small = narrow.value;
  const open = state.ui.captionOpen.value, brief = state.ui.captionBrief.value;

  return (
    <header class="masthead">
      <div class="masthead-name">
        <h1>AVBD Sandbox</h1>
        {small
          ? <MastheadTools />
          : <button type="button" class="link byline" onClick={() => void (state.ui.overlay.value = 'about')}>After Giles, Diaz and Yuksel, 2025</button>}
        {!small && <a class="link byline" href="./how-it-works.html">How it works</a>}
        {!small && <Loading />}
      </div>
      {!small && <Leafing />}
      {def && (
        <div class="caption" key={def.id}>
          <h2>
            <button type="button" class="caption-title" aria-expanded={open && !brief} onClick={() => toggleCaption(state)}>
              <span><b>{sentence(figureLabel(def, state.catalog.value))}</b> <i>{sentence(def.title)}</i></span>
              <Icon name={open && !brief ? 'up' : 'down'} size={18} />
            </button>
          </h2>
          {!state.coming.value && <ExerciseLine />}
          {!small && open && <CaptionText def={def} brief={brief} />}
          {!small && open && !state.coming.value && <div class="caption-options"><PlateOptions /></div>}
          {!small && open && !state.coming.value && <CompareOffer />}
        </div>
      )}
      {small && (
        <div class="masthead-below">
          {def && <div class={`caption-body${open ? '' : ' is-folded'}`} key={def.id} inert={!open}><CaptionText def={def} /><CompareOffer /></div>}
          <Loading />
        </div>
      )}
    </header>
  );
}

function CaptionText({ def, brief = false }: { def: SceneDef; brief?: boolean }): JSX.Element {
  const exercise = findExercise(def.id), { keys } = def;
  /** A finger has no keys. */
  const plain = (s: string): string => (coarsePointer.value && keys ? touchHint(s, controlsOf(keys, def.controls)) : s);
  const hint = (coarsePointer.value && exercise?.touch) || (def.hint && plain(def.hint));
  return (
    <>
      {/* The goal of an exercise stands above it already. */}
      {!(brief && hint) && <p class="caption-text">{exercise ? plain(exercise.text) : def.caption}</p>}
      {hint && <p class="caption-hint">{hint}</p>}
      {!brief && <ExerciseLinks scene={def.id} />}
    </>
  );
}

/** The index, and the arrows to the plates before and after this one. */
function Leafing(): JSX.Element {
  const { state, actions } = useUi();
  const list = state.catalog.value;
  const at = list.findIndex((d) => d.id === (state.coming.value ?? state.scene.value)?.id);
  const arrow = (offset: 1 | -1) => {
    const to = neighbour(state, offset);
    return {
      label: offset > 0 ? 'Next plate' : 'Previous plate', shortcut: offset > 0 ? ']' : '[', tip: 'below' as const, hint: to?.title,
      onHover: () => { if (to) actions.prepareScene(to.id); }, onClick: () => loadNeighbour(state, actions, offset),
    };
  };
  return (
    <nav class="masthead-nav" aria-label="Plates">
      <button type="button" class="link" aria-label="Index of plates" aria-keyshortcuts="P" onClick={() => void (state.ui.overlay.value = 'plates')}>
        <Icon name="plates" size={18} /> Index <kbd>P</kbd>
      </button>
      {!state.tour.value && <a class="link" href="#tour"><Icon name="play" size={18} /> Take the tour</a>}
      <span class="pair">
        <IconButton icon="prev" {...arrow(-1)} />
        <span class="place">{at >= 0 && `${at + 1} of ${list.length}`}</span>
        <IconButton icon="next" {...arrow(1)} />
      </span>
    </nav>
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
