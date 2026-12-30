import { signal, type ReadonlySignal } from '@preact/signals';

export function media(query: string): ReadonlySignal<boolean> {
  // Outside a browser, where only the logic is tested, nothing is small and nobody has asked for anything.
  if (typeof window === 'undefined') return signal(false);
  const list = window.matchMedia(query);
  const matches = signal(list.matches);
  list.addEventListener('change', (e) => void (matches.value = e.matches));
  return matches;
}

// The same breakpoints as in the style sheets.
/** One column, the dock along the lower edge, and room for one panel at a time. */
export const narrow = media('(max-width: 720px), (max-height: 520px)');
/** A small screen held upright. Its panels are sheets that can be dragged; on its side they stand at the right edge. */
export const sheeted = media('(max-width: 720px) and (min-height: 521px), (max-width: 639px)');
/** A phone on its side. */
export const sideways = media('(max-height: 520px) and (min-width: 640px) and (pointer: coarse)');
/** Room for the list of scenes beside the scene: it stays while one goes from one to the next. */
export const spacious = media('(min-width: 1080px) and (min-height: 521px)');
export const coarsePointer = media('(pointer: coarse)');
/** There is a mouse or a trackpad, and so most likely a keyboard. */
export const finePointer = media('(any-pointer: fine)');
/** Somebody who gets unwell from things that move. */
export const calm = media('(prefers-reduced-motion: reduce)');
