// One line for whoever is here for the first time: how to take hold of things and how to look around. It goes once something has been pulled or thrown,
// after a while, or when it is closed, and does not come back in the same browser.
import { computed, effect, signal } from '@preact/signals';
import type { AppState } from '../app/state.ts';
import { coarsePointer } from './media.ts';

const KEY = 'avbd.guide';
/** Milliseconds: until the scene has been looked at, and after which a line has been read or never will be. */
const PAUSE = 1600;
const LASTS = 20_000;

/** The line for the scene on the page, or null where others do the talking. */
export function firstWords(state: AppState): string | null {
  if (!state.scene.value || state.lab.value || state.tour.value || state.exercise.value) return null;
  // The pad for steering needs the room, and tells what to do by itself.
  if (coarsePointer.value && state.sceneKeys.value.length > 0) return null;
  return coarsePointer.value ? 'Drag anything to pull it. Drag empty space to look around, pinch to zoom.' : 'Drag anything to pull it. Drag empty space to look around, scroll to zoom.';
}

/** This browser has seen it. */
const seen = signal(true);
const shown = signal(false);

/** The line to print now. */
export const presentLine = (state: AppState): string | null => (shown.value && !seen.value ? firstWords(state) : null);

export function closeGuide(): void {
  if (seen.peek()) return;
  seen.value = true;
  try {
    localStorage.setItem(KEY, 'seen');
  } catch {
    // Then it comes again next time.
  }
}

function recall(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

/** Follows what the visitor does. */
export function installGuide(state: AppState): () => void {
  seen.value = recall();
  const running = computed(() => !seen.value && state.ready.value && !state.loading.value && !state.coming.value && !state.ui.overlay.value && firstWords(state) !== null);
  const stops = [
    effect(() => { if (state.used.value.size > 0) closeGuide(); }),
    effect(() => {
      shown.value = false;
      if (!running.value) return;
      let timer = window.setTimeout(() => {
        shown.value = true;
        timer = window.setTimeout(closeGuide, LASTS);
      }, PAUSE);
      return () => clearTimeout(timer);
    }),
  ];
  return () => { for (const stop of stops) stop(); };
}
