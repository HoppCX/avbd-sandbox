// The caption of a scene on a small screen lies over the scene: it is there when a scene opens and steps back by itself, once it has been read or as
// soon as a hand goes to work. The title always stays, and brings it back. In a large window there is room for both, and the style sheet decides.
import { effect } from '@preact/signals';
import type { AppState } from '../app/state.ts';
import { narrow } from './media.ts';

/** Milliseconds to read a caption: some to find it, some for every character, and never longer than somebody stays patient. */
export const readingTime = (text: string): number => Math.min(12_000, 2000 + 50 * text.length);

/** Shows the rest of a caption, or puts it away. */
export const toggleCaption = ({ ui }: AppState): void => void (ui.captionOpen.value = !ui.captionOpen.peek());

export function installCaption(state: AppState): () => void {
  const { captionOpen, inspector, instrumentsOpen, toolOptionsOpen } = state.ui;
  const stops = [
    effect(() => {
      void [state.scene.value, narrow.value];
      captionOpen.value = true;
    }),
    effect(() => {
      const def = state.scene.value;
      if (!narrow.value || !def || state.loading.value) return;
      const timer = window.setTimeout(() => void (captionOpen.value = false), readingTime(def.caption + (def.hint ?? '')));
      return () => clearTimeout(timer);
    }),
    effect(() => {
      if (narrow.value && (inspector.value || instrumentsOpen.value || toolOptionsOpen.value || state.compare.value)) captionOpen.value = false;
    }),
  ];
  const onDown = (e: PointerEvent): void => {
    if (narrow.peek() && e.target instanceof HTMLCanvasElement && e.target.id === 'view') captionOpen.value = false;
  };
  window.addEventListener('pointerdown', onDown);
  return () => {
    window.removeEventListener('pointerdown', onDown);
    for (const stop of stops) stop();
  };
}
