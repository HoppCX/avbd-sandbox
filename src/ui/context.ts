import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { AppActions, AppState } from '../app/state.ts';

export interface UiContext {
  state: AppState;
  actions: AppActions;
}

const Context = createContext<UiContext | null>(null);
export const UiProvider = Context.Provider;

export function useUi(): UiContext {
  const value = useContext(Context);
  if (!value) throw new Error('useUi needs a UiProvider above it');
  return value;
}
