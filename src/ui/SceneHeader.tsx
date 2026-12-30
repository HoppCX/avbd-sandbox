import type { JSX } from 'preact';
import type { SceneDef } from '../scene/types.ts';
import { findExercise } from '../exercises/list.ts';
import { toggleCaption } from './caption.ts';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { ExerciseLine } from './Exercise.tsx';
import { figureLabel, formatCount, hintFor } from './format.ts';
import { Icon } from './icons.tsx';
import { coarsePointer, narrow } from './media.ts';
import { SECTIONS } from './sections.ts';
import { loadNeighbour, neighbour } from './shortcuts.ts';
import { MoreMenu, RecordingButton, ShareButton } from './Toolbar.tsx';

/**
 * Top left: the way to all scenes, and below it what this one is called and shows. What has been asked for is announced at once, whatever is still on
 * the page.
 */
export function SceneHeader(): JSX.Element {
  const { state } = useUi(), { captionOpen, browser, overlay } = state.ui;
  const def = state.coming.value ?? state.scene.value, coming = state.coming.value !== null, small = narrow.value, open = captionOpen.value;
  return (
    <header class={`masthead${browser.value && !small ? ' is-aside' : ''}`}>
      <div class="masthead-bar slip">
        <h1><button type="button" title="About this page" onClick={() => void (overlay.value = 'about')}>AVBD<span> Sandbox</span></button></h1>
        {small ? <SmallTools /> : <Leafing />}
      </div>
      <Loading />
      {def && (
        <div class="caption" key={def.id}>
          <p class="eyebrow">{eyebrow(def)}</p>
          <h2 class="caption-title">
            {small ? <button type="button" aria-expanded={open} onClick={() => toggleCaption(state)}>{def.title}<Icon name={open ? 'up' : 'down'} size={18} /></button> : def.title}
          </h2>
          {!coming && <ExerciseLine />}
          <div class={`caption-body${small && !open ? ' is-folded' : ''}`} inert={small && !open}>
            <p class="caption-text">{findExercise(def.id)?.text ?? def.caption}</p>
            {small && <Hint def={def} />}
            {!small && !coming && <SceneActions />}
          </div>
        </div>
      )}
    </header>
  );
}

/** "Fig. 12 · Cloth and soft bodies" */
const eyebrow = (def: SceneDef): string => [figureLabel(def), def.category === 'exercises' ? '' : SECTIONS.find((s) => s.id === def.category)?.title].filter(Boolean).join(' \u00b7 ');

function Hint({ def }: { def: SceneDef }): JSX.Element | null {
  const hint = hintFor(def, coarsePointer.value);
  return hint ? <p class="caption-hint">{hint}</p> : null;
}

/** The list of all scenes, and the arrows to the ones before and after this one. */
function Leafing(): JSX.Element {
  const { state, actions } = useUi(), { browser } = state.ui;
  const arrow = (offset: 1 | -1) => {
    const to = neighbour(state, offset);
    return {
      label: offset > 0 ? 'Next scene' : 'Previous scene', shortcut: offset > 0 ? ']' : '[', tip: 'below' as const, hint: to?.title,
      onHover: () => { if (to) actions.prepareScene(to.id); }, onClick: () => loadNeighbour(state, actions, offset),
    };
  };
  return (
    <nav class="masthead-nav" aria-label="Scenes">
      <button type="button" class="browse" aria-expanded={browser.value} aria-keyshortcuts="P" onClick={() => void (browser.value = !browser.value)}><Icon name="grid" size={16} /> Scenes</button>
      <IconButton icon="prev" {...arrow(-1)} />
      <IconButton icon="next" {...arrow(1)} />
    </nav>
  );
}

/** What this scene does on a key, and what can be set in it, as buttons rather than as things to know. */
function SceneActions(): JSX.Element | null {
  const { state, actions } = useUi(), { inspector } = state.ui, { action, left, right } = state.controls.value;
  const settings = (state.scene.value?.options?.length ?? 0) > 0 && inspector.value !== 'scene';
  // A scene that is steered has it among its other keys, see Helm.tsx.
  const alone = action !== undefined && !left && !right && !coarsePointer.value;
  if (!alone && !settings) return null;
  const press = (down: boolean): void => actions.drive(0, 0, down);
  return (
    <div class="scene-actions">
      {alone && (
        <button
          type="button" class={`chip${state.sticks.value.action ? ' is-down' : ''}`} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); press(true); }} onLostPointerCapture={() => press(false)}
          onKeyDown={(e) => { if (e.key === 'Enter') press(true); }} onKeyUp={() => press(false)} onBlur={() => press(false)}
        >{action} <kbd>Space</kbd></button>
      )}
      {settings && <button type="button" class="chip is-quiet" onClick={() => void (inspector.value = 'scene')}><Icon name="tune" size={16} /> Adjust</button>}
    </div>
  );
}

function SmallTools(): JSX.Element {
  const { state } = useUi();
  return (
    <div class="masthead-tools">
      {state.recording.value === null ? <RunningHead /> : <RecordingButton />}
      <ShareButton />
      <MoreMenu />
    </div>
  );
}

function Loading(): JSX.Element | null {
  const { state } = useUi();
  const info = state.status.value.kind === 'starting' ? { label: 'Starting the GPU', progress: null } : state.loading.value;
  if (!info) return null;
  return (
    <div class="loading" role="status">
      <div class={`loading-rule${info.progress === null ? ' is-open' : ''}`} style={{ '--at': info.progress ?? 0.3 }} />
      <span>{info.label}</span>
    </div>
  );
}

/** Small screens: the two numbers that tell the most, as small as a page number. The dock has the way to the rest. */
function RunningHead(): JSX.Element | null {
  const { state } = useUi();
  const { bodies } = state.stats.value;
  if (bodies === 0) return null;
  return <p class="running-head"><span class="running-bodies"><b>{formatCount(bodies)}</b> bodies</span> <span><b>{Math.round(state.fps.value)}</b> fps</span></p>;
}
