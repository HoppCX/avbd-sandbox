// How much of a caption there is room for. On a small screen it lies over the scene: it is there when a scene opens and steps back by itself, once it
// has been read or as soon as a hand goes to work. In a low window beside open panels it is shortened. The title always stays, and brings back all of it.
import { batch, effect, signal } from '@preact/signals';
import type { AppState } from '../app/state.ts';
import { media, narrow } from './media.ts';

/** Milliseconds to read a caption: some to find it, some for every character, and never longer than somebody stays patient. */
export const readingTime = (text: string): number => Math.min(12_000, 2000 + 50 * text.length);

/** `brief` leaves out what to look at and keeps what to do. */
export type CaptionRoom = 'all' | 'brief' | 'none';

/** The page as it is built goes by this as well, see index.html. */
const cramped = media('(max-width: 1240px) and (max-height: 700px)');
const low = media('(max-height: 860px)');
const slim = media('(max-width: 1400px)');
const lifted = media('(max-width: 1199px)');
/** The large plot reaches up to the caption. */
const tight = media('(max-height: 1000px), (max-width: 980px)');

function room({ ui, lab }: AppState): CaptionRoom {
  const plot = ui.instrumentsOpen.value, inspector = ui.inspector.value !== null, figure = lab.value !== null;
  if (cramped.value || (plot && tight.value) || (figure && lifted.value && low.value)) return 'none';
  return (inspector && slim.value) || (figure && low.value) ? 'brief' : 'all';
}

/** What the visitor has asked for in a large window: the whole caption, or none. Null: whatever there is room for. */
const wish = signal<boolean | null>(null);

/** Shows the rest of a caption, or puts it away. */
export function toggleCaption({ ui }: AppState): void {
  if (narrow.peek()) ui.captionOpen.value = !ui.captionOpen.peek();
  else wish.value = !ui.captionOpen.peek() || ui.captionBrief.peek();
}

export function installCaption(state: AppState): () => void {
  const { captionOpen, captionBrief, inspector, instrumentsOpen, toolOptionsOpen } = state.ui;
  let timer = 0;
  const stops = [
    effect(() => {
      void state.scene.value;
      if (narrow.value) captionOpen.value = true;
      // Whoever wants none wants none of the next plate either.
      else if (wish.peek()) wish.value = null;
    }),
    effect(() => {
      const fits = narrow.value ? 'all' : room(state);
      batch(() => {
        if (!narrow.value) captionOpen.value = wish.value ?? fits !== 'none';
        captionBrief.value = fits !== 'all' && !wish.value;
      });
    }),
    effect(() => {
      const def = state.scene.value;
      if (!narrow.value || !def || state.loading.value) return;
      timer = window.setTimeout(() => void (captionOpen.value = false), readingTime(def.caption + (def.hint ?? '')));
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
