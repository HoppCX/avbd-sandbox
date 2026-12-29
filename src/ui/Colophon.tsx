import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { formatClock, scaleBar } from './format.ts';
import { Icon } from './icons.tsx';

/** Bottom right corner of the plate: scale bar and ways to take the figure with you. */
export function Colophon(): JSX.Element {
  const { state } = useUi();
  return (
    <div class="colophon">
      <ScaleBar />
      <ReturnView />
      <CaptureButtons />
      <IconButton icon="help" label="Help" shortcut="?" onClick={() => void (state.ui.overlay.value = 'help')} />
    </div>
  );
}

/** The way back to the opening view, offered once the person has left it. */
export function ReturnView({ named = false }: { named?: boolean }): JSX.Element | null {
  const { state, actions } = useUi();
  if (!state.strayed.value) return null;
  return named
    ? <button type="button" class="return-view slip" onClick={() => actions.resetCamera()}><Icon name="home" size={20} /> Return the view</button>
    : <IconButton icon="home" label="Return the view" shortcut="C" onClick={() => actions.resetCamera()} />;
}

/** While a film is being recorded: how long it is, and the way to end it. */
export function RecordingButton(): JSX.Element | null {
  const { state, actions } = useUi();
  const seconds = state.recording.value;
  if (seconds === null) return null;
  return <IconButton icon="stop" label="Stop recording" class="is-recording" tip="below" onClick={() => actions.toggleRecording()}><span class="clock">{formatClock(seconds)}</span></IconButton>;
}

export function CaptureButtons(): JSX.Element {
  const { state, actions } = useUi();
  const seconds = state.recording.value;
  /** Remounts the crop marks, which play their animation once. */
  const shots = useSignal(0);
  return (
    <div class="capture">
      <IconButton icon="share" label="Save or share" onClick={() => void (state.ui.overlay.value = 'keep')} />
      <IconButton icon="camera" label="Save a picture" onClick={() => { shots.value++; actions.saveImage(); }} />
      <IconButton icon={seconds === null ? 'record' : 'stop'} label={seconds === null ? 'Record video' : 'Stop recording'} pressed={seconds !== null} class={seconds === null ? '' : 'is-recording'} onClick={() => actions.toggleRecording()}>
        {seconds !== null && <span class="clock">{formatClock(seconds)}</span>}
      </IconButton>
      {seconds === null && <IconButton icon="replay" label="Film the last ten seconds" disabled={state.past.value === null} onClick={() => actions.saveReplay()} />}
      {shots.value > 0 && <CropMarks key={shots.value} />}
    </div>
  );
}

/** Printer's crop marks close in on the page for a moment when a picture is taken. */
const CropMarks = (): JSX.Element => <div class="crop-marks" aria-hidden="true"><i /><i /><i /><i /></div>;

function ScaleBar(): JSX.Element | null {
  const bar = scaleBar(useUi().state.pixelsPerMetre.value, 110);
  if (!bar) return null;
  return (
    <div class="scale-bar" role="img" aria-label={`Scale bar: ${bar.label}`}>
      <span>{bar.label}</span>
      <div style={{ width: `${bar.pixels.toFixed(1)}px` }} />
    </div>
  );
}
