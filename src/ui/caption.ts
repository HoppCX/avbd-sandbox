// On a small screen the caption lies over the scene. It is there when a scene opens and steps back by itself: once it has been read, or as soon as
// a hand goes to work. The title stays, and brings it back.
import { effect } from '@preact/signals';
import type { AppState } from '../app/state.ts';
import { narrow } from './media.ts';

/** Milliseconds to read a caption: some to find it, some for every character, and never longer than somebody stays patient. */
export const readingTime = (text: string): number => Math.min(12_000, 2000 + 50 * text.length);

export function installCaption(state: AppState): () => void {
  const { captionOpen, inspector, instrumentsOpen, toolOptionsOpen } = state.ui;
  let timer = 0;
  const stops = [
    effect(() => {
      void state.scene.value;
      captionOpen.value = true;
    }),
    effect(() => {
      const def = state.scene.value;
      if (!narrow.value || !def || state.loading.value) return;
      timer = window.setTimeout(() => void (captionOpen.value = false), readingTime(def.caption + (def.hint ?? '')));
      return () => clearTimeout(timer);
    }),
    effect(() => {
      if (narrow.value && (inspector.value || instrumentsOpen.value || toolOptionsOpen.value)) captionOpen.value = false;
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
