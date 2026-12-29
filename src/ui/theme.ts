import type { AppActions, AppState } from '../app/state.ts';
import { calm } from './media.ts';

/** Day and night pass into each other, panels and scene together, where the browser can do that. */
export function setTheme(actions: AppActions, theme: AppState['view']['value']['theme']): void {
  const turn = (): void => actions.setView('theme', theme);
  // In a page that nobody sees the browser refuses, and says so.
  if (calm.value || document.hidden || !document.startViewTransition) return turn();
  const { finished } = document.startViewTransition(turn);
  finished.catch(() => {});
}
