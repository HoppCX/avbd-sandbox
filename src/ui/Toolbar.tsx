import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { OFFERS, PLAIN_VBD } from '../app/compare.ts';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { formatClock } from './format.ts';
import { Icon, type IconName } from './icons.tsx';
import { narrow } from './media.ts';
import { setTheme } from './theme.ts';

/** Top right: comparing, sharing, the panel, and one menu for all that is wanted now and then. */
export function Toolbar(): JSX.Element {
  const { inspector } = useUi().state.ui, open = inspector.value !== null;
  return (
    <div class="toolbar slip">
      <RecordingButton />
      <CompareButton />
      <ShareButton />
      <MoreMenu />
      <IconButton icon="tune" label={open ? 'Hide the panel' : 'Scene, solver and view'} shortcut="I" tip="below" pressed={open} onClick={() => void (inspector.value = open ? null : 'scene')} />
    </div>
  );
}

export function ShareButton(): JSX.Element {
  const { overlay } = useUi().state.ui;
  return <IconButton icon="share" label="Save or share" tip="below" onClick={() => void (overlay.value = 'keep')} />;
}

/** Divides the picture between two solvers, and puts it together again. */
function CompareButton(): JSX.Element | null {
  const { state, actions } = useUi(), on = state.compare.value !== null, def = state.scene.value;
  if (!def || state.lab.value || state.exercise.value) return null;
  const offer = OFFERS[def.id];
  return (
    <button type="button" class="compare-offer tip-below" aria-pressed={on} aria-keyshortcuts="Y" onClick={() => actions.compare(on ? null : offer?.rival ?? PLAIN_VBD)}>
      <Icon name="compare" size={17} /> {on ? 'Stop comparing' : 'Compare'}
      <span class="tip" aria-hidden="true">{on ? 'Back to one world' : offer?.fate ?? 'The same scene twice, solved by AVBD and by plain VBD'}<kbd>Y</kbd></span>
    </button>
  );
}

/** While a film is being recorded: how long it is, and the way to end it. */
export function RecordingButton(): JSX.Element | null {
  const { state, actions } = useUi();
  const seconds = state.recording.value;
  if (seconds === null) return null;
  return <IconButton icon="stop" label="Stop recording" class="is-recording" tip="below" onClick={() => actions.toggleRecording()}><span class="clock">{formatClock(seconds)}</span></IconButton>;
}

/** Printer's crop marks close in on the page for a moment when a picture is taken. */
const CropMarks = (): JSX.Element => <div class="crop-marks" aria-hidden="true"><i /><i /><i /><i /></div>;

export function MoreMenu(): JSX.Element {
  const { state, actions } = useUi(), open = useSignal(false), root = useRef<HTMLDivElement>(null);
  /** Remounts the crop marks, which play their animation once. */
  const shots = useSignal(0);
  const full = useFullScreen(), { theme } = state.view.value, sound = state.sound.value, filming = state.recording.value !== null, small = narrow.value;
  useEffect(() => {
    if (!open.value) return;
    const away = (e: Event): void => { if (!(e.target instanceof Node) || !root.current?.contains(e.target)) open.value = false; };
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        open.value = false;
        root.current?.querySelector('button')?.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const all = [...root.current!.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')], at = all.indexOf(document.activeElement as HTMLElement);
        all[e.key === 'ArrowDown' ? (at + 1) % all.length : (at <= 0 ? all.length : at) - 1]?.focus();
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key, { capture: true });
    };
  }, [open.value]);
  const then = (act: () => void) => () => {
    open.value = false;
    act();
  };
  const item = (icon: IconName, name: string, act: () => void, { keys, on, disabled }: { keys?: string; on?: boolean; disabled?: boolean } = {}): JSX.Element => (
    <button type="button" role={on === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={on} disabled={disabled} onClick={then(act)}><Icon name={icon} size={18} /><span>{name}</span>{keys && <kbd>{keys}</kbd>}</button>
  );
  return (
    <div class="more" ref={root}>
      <IconButton icon="more" label="More" tip="below" expanded={open.value} onClick={() => void (open.value = !open.value)} />
      {open.value && (
        <div class="menu slip" role="menu" aria-label="More">
          {item('camera', 'Save a picture', () => { shots.value++; actions.saveImage(); })}
          {item(filming ? 'stop' : 'record', filming ? 'Stop recording' : 'Record a video', () => actions.toggleRecording())}
          {item('replay', 'Film the last ten seconds', () => actions.saveReplay(), { disabled: filming || state.past.value === null })}
          <hr />
          {item(sound ? 'sound' : 'silence', sound ? 'Sound off' : 'Sound on', () => actions.setSound(!sound), { keys: 'U' })}
          {item(theme === 'day' ? 'night' : 'day', theme === 'day' ? 'Dark' : 'Light', () => setTheme(actions, theme === 'day' ? 'night' : 'day'), { keys: 'N' })}
          {full.possible && item(full.on ? 'shrink' : 'expand', full.on ? 'Leave full screen' : 'Full screen', full.toggle)}
          {!small && item('hide', 'Hide the interface', () => { state.ui.visible.value = false; state.notice.value = { text: 'Press H to bring the panels back.', tone: 'info' }; }, { keys: 'H' })}
          <hr />
          <a role="menuitem" href="#tour" onClick={then(() => undefined)}><Icon name="play" size={18} /><span>Guided tour</span></a>
          <a role="menuitem" href="./how-it-works.html"><Icon name="book" size={18} /><span>How it works</span></a>
          {item('help', 'Controls', () => void (state.ui.overlay.value = 'help'), { keys: '?' })}
          {item('info', 'About', () => void (state.ui.overlay.value = 'about'))}
        </div>
      )}
      {shots.value > 0 && <CropMarks key={shots.value} />}
    </div>
  );
}

function useFullScreen(): { possible: boolean; on: boolean; toggle(): void } {
  const on = useSignal(document.fullscreenElement != null);
  useEffect(() => {
    const look = (): void => void (on.value = document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', look);
    return () => document.removeEventListener('fullscreenchange', look);
  }, []);
  const toggle = (): void => void (on.value ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: 'hide' })).catch(() => undefined);
  return { possible: document.fullscreenEnabled, on: on.value, toggle };
}
