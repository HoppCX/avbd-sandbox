import { signal, type ReadonlySignal } from '@preact/signals';

function media(query: string): ReadonlySignal<boolean> {
  const list = window.matchMedia(query);
  const matches = signal(list.matches);
  list.addEventListener('change', (e) => void (matches.value = e.matches));
  return matches;
}

/** The layout with bottom sheets. The same breakpoint as in styles/layout.css. */
export const narrow = media('(max-width: 720px), (max-height: 520px)');
/** Panels at both sides, and still room for the scene between them. */
export const roomy = media('(min-width: 1400px)');
export const coarsePointer = media('(pointer: coarse)');
