import type { JSX } from 'preact';
import type { UiState } from '../app/state.ts';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { coarsePointer, roomy } from './media.ts';

const KEY = 'avbd.welcomed';

/** Whether this browser has been here before. Browsers that keep nothing count as new ones. */
export function isFirstVisit(): boolean {
  try {
    return localStorage.getItem(KEY) === null;
  } catch {
    return true;
  }
}

export function endWelcome(ui: UiState): void {
  if (!ui.welcome.value) return;
  ui.welcome.value = false;
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    // Then it says hello again next time.
  }
}

/** One line on what the hand can do, until it has done it. */
export function Welcome(): JSX.Element | null {
  const { status, ui, tool, loading, ready, scene, lab, compare, sceneKeys, tour } = useUi().state;
  if (tour.value) return null;
  // Not before there is something to pull on.
  if (status.value.kind !== 'running' || !ui.welcome.value || loading.value || !ready.value || !scene.value || !ui.visible.value || tool.value !== 'grab') return null;
  // In a figure of the Lab it would lie on the sub-captions.
  if (lab.value || ui.toolOptionsOpen.value || ui.instrumentsOpen.value || ui.overlay.value || (ui.inspector.value && !roomy.value)) return null;
  // The divider of a comparison has its knob there.
  if (compare.value) return null;
  // The pad for steering needs the room, and tells what to do by itself.
  if (sceneKeys.value.length > 0 && coarsePointer.value) return null;
  return (
    <div class="welcome slip">
      {coarsePointer.value
        ? <p><b>Pull on anything.</b> Empty space turns the view, two fingers move and zoom. <a class="link" href="#tour">Or take the tour</a></p>
        : (
          <p>
            <b>Drag a body</b> to pull on it. <b>Drag empty space</b> to look around.{' '}
            <button type="button" class="link" onClick={() => void (ui.overlay.value = 'help')}>All controls</button>
          </p>
        )}
      <IconButton icon="close" label="Close" onClick={() => endWelcome(ui)} />
    </div>
  );
}
