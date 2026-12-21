import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { formatClock, scaleBar } from './format.ts';

/** Bottom right corner of the plate: scale bar and ways to take the figure with you. */
export function Colophon(): JSX.Element {
  const { state } = useUi();
  return (
    <div class="colophon">
      <ScaleBar />
      <CaptureButtons />
      <IconButton icon="help" label="Help" shortcut="?" onClick={() => void (state.ui.overlay.value = 'help')} />
    </div>
  );
}

export function CaptureButtons(): JSX.Element {
  const { state, actions } = useUi();
  const seconds = state.recording.value;
  /** Remounts the crop marks, which play their animation once. */
  const shots = useSignal(0);
  return (
    <div class="capture">
      <IconButton icon="share" label="Copy a link" onClick={() => actions.shareLink()} />
      <IconButton icon="camera" label="Save a picture" onClick={() => { shots.value++; actions.saveImage(); }} />
      <IconButton icon={seconds === null ? 'record' : 'stop'} label={seconds === null ? 'Record video' : 'Stop recording'} pressed={seconds !== null} class={seconds === null ? '' : 'is-recording'} onClick={() => actions.toggleRecording()}>
        {seconds !== null && <span class="clock">{formatClock(seconds)}</span>}
      </IconButton>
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
