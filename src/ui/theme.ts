import type { AppActions, AppState } from '../app/state.ts';
import { calm } from './media.ts';

/** Light and dark pass into each other, panels and scene together, where the browser can do that. The head of index.html reads what is kept here. */
export function setTheme(actions: AppActions, theme: AppState['view']['value']['theme']): void {
  try {
    localStorage.setItem('avbd.theme', theme);
  } catch {
    // Then it is dark again next time.
  }
  const turn = (): void => actions.setView('theme', theme);
  // In a page that nobody sees the browser refuses, and says so.
  if (calm.value || document.hidden || !document.startViewTransition) return turn();
  const { finished } = document.startViewTransition(turn);
  finished.catch(() => {});
}
