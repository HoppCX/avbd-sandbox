// The interface as it looks before anything runs. The build renders it into the page (tools/build/still.ts), so that the first paint is complete;
// mountUi() then takes over the very same elements.
import { render } from 'preact';
import { CATALOG, FIRST_SCENE, findDef } from '../app/catalog.ts';
import { createState, presentScene, stateActions, type AppActions } from '../app/state.ts';
import { defaultOptions } from '../scene/catalog.ts';
import { DEFAULT_PARAMS } from '../sim/defaults.ts';
import { App } from './App.tsx';
import { UiProvider } from './context.ts';

/** `inspector`: with the panel that wide windows open with, see main.tsx. */
export function renderStill(root: Element, inspector: boolean): void {
  const state = createState();
  const def = findDef(FIRST_SCENE)!;
  state.catalog.value = CATALOG;
  presentScene(state, def, defaultOptions(def), DEFAULT_PARAMS, DEFAULT_PARAMS);
  if (inspector) state.ui.inspector.value = 'solver';
  // Nobody can press a button of a picture.
  const actions = stateActions(state) as AppActions;
  render(<UiProvider value={{ state, actions }}><App /></UiProvider>, root);
}
