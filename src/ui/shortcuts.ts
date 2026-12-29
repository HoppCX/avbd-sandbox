// Every keyboard shortcut, in one table that both the key handler and the help sheet read.
import type { AppActions, AppState, ToolId } from '../app/state.ts';
import type { SceneDef } from '../scene/types.ts';

export type ShortcutGroup = 'Time' | 'Tools' | 'Panels' | 'Plates';

export interface Shortcut {
  /** As printed. */
  keys: string;
  what: string;
  group: ShortcutGroup;
  /** Compared with KeyboardEvent.key, letters in lower case. */
  match: readonly string[];
  run(state: AppState, actions: AppActions, key: string): void;
}

const tool = (keys: string, id: ToolId, what: string, match: readonly string[] = [keys.toLowerCase()]): Shortcut => ({
  keys, what, group: 'Tools', match,
  run: (state, actions) => {
    if (state.lab.value?.tools?.includes(id) === false) return;
    // Pressing the key again opens or closes the tool's options, as clicking its button does.
    state.ui.toolOptionsOpen.value = state.tool.value === id ? !state.ui.toolOptionsOpen.value : true;
    actions.setTool(id);
  },
});

/** The neighbour of the current scene in the index, wrapping around. */
export function neighbour(state: AppState, offset: 1 | -1): SceneDef | undefined {
  const list = state.catalog.value;
  const at = list.findIndex((d) => d.id === state.scene.value?.id);
  return list[(Math.max(at, offset > 0 ? -1 : 0) + offset + list.length) % list.length];
}

export function loadNeighbour(state: AppState, actions: AppActions, offset: 1 | -1): void {
  const next = neighbour(state, offset);
  if (next) actions.loadScene(next.id);
}

export const SHORTCUTS: readonly Shortcut[] = [
  { keys: 'Space, K', what: 'Pause or continue', group: 'Time', match: [' ', 'k'], run: (_, a) => a.togglePlay() },
  { keys: '.', what: 'Advance a single step', group: 'Time', match: ['.'], run: (_, a) => a.step() },
  { keys: 'R', what: 'Reset the scene', group: 'Time', match: ['r'], run: (_, a) => a.reset() },
  { keys: 'U', what: 'Sound on or off', group: 'Time', match: ['u'], run: (s, a) => a.setSound(!s.sound.value) },

  tool('G', 'grab', 'Grab and pull'),
  tool('T', 'throw', 'Throw a ball'),
  tool('S', 'spawn', 'Spawn a body'),
  tool('B', 'blast', 'Blast, attract, vortex, wind'),
  tool('X', 'cut', 'Cut joints, cloth and springs'),
  tool('L', 'link', 'Link two bodies'),
  tool('Del', 'remove', 'Remove a body', ['delete', 'backspace']),

  { keys: 'I', what: 'Show or hide the inspector', group: 'Panels', match: ['i'], run: (s) => void (s.ui.inspector.value = s.ui.inspector.value ? null : 'solver') },
  { keys: 'M', what: 'Enlarge the measurements', group: 'Panels', match: ['m'], run: (s) => void (s.ui.instrumentsOpen.value = !s.ui.instrumentsOpen.value) },
  { keys: 'V', what: 'Switch between AVBD and VBD', group: 'Panels', match: ['v'], run: (s, a) => { if (!s.lab.value) a.setParam('method', s.params.value.method === 'avbd' ? 'vbd' : 'avbd'); } },
  { keys: 'N', what: 'Day or night', group: 'Panels', match: ['n'], run: (s, a) => a.setView('theme', s.view.value.theme === 'day' ? 'night' : 'day') },
  { keys: 'C', what: 'Return the view', group: 'Panels', match: ['c'], run: (_, a) => a.resetCamera() },
  { keys: 'H', what: 'Hide or show everything', group: 'Panels', match: ['h'], run: (s) => {
    s.ui.visible.value = !s.ui.visible.value;
    s.notice.value = s.ui.visible.value ? null : { text: 'Press H to bring the panels back.', tone: 'info' };
  } },
  {
    keys: 'Esc', what: 'Close options and plot, bring the panels back', group: 'Panels', match: ['escape'],
    run: ({ ui }) => {
      if (ui.toolOptionsOpen.value) ui.toolOptionsOpen.value = false;
      else if (!ui.visible.value) ui.visible.value = true;
      else if (ui.instrumentsOpen.value) ui.instrumentsOpen.value = false;
    },
  },
  { keys: '?', what: 'This sheet', group: 'Panels', match: ['?'], run: (s) => void (s.ui.overlay.value = 'help') },

  { keys: 'P', what: 'Open the index of plates', group: 'Plates', match: ['p'], run: (s) => void (s.ui.overlay.value = 'plates') },
  { keys: '[  ]', what: 'Previous, next plate', group: 'Plates', match: ['[', ']'], run: (s, a, key) => loadNeighbour(s, a, key === ']' ? 1 : -1) },
  {
    keys: '1 \u2013 9', what: 'The first nine plates', group: 'Plates', match: ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
    run: (s, a, key) => {
      const def = s.catalog.value[Number(key) - 1];
      if (def) a.loadScene(def.id);
    },
  },
];

export interface KeyPress {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/** The kinds of element that keep some keys for themselves. */
export type KeyTarget = 'text' | 'button' | 'other';

/** The shortcut a key press stands for, or null. Keys that the scene takes for itself, such as W A S D, are never shortcuts. */
export function matchShortcut(press: KeyPress, target: KeyTarget, sceneKeys: readonly string[]): Shortcut | null {
  if (press.ctrlKey || press.metaKey || press.altKey || target === 'text') return null;
  const key = press.key.toLowerCase();
  if (target === 'button' && key === ' ') return null;
  if (sceneKeys.includes(key)) return null;
  return SHORTCUTS.find((s) => s.match.includes(key)) ?? null;
}

function targetKind(target: EventTarget | null): KeyTarget {
  if (!(target instanceof HTMLElement)) return 'other';
  if (target instanceof HTMLInputElement) return target.type === 'range' ? 'other' : target.type === 'checkbox' || target.type === 'radio' ? 'button' : 'text';
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return 'text';
  return target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement ? 'button' : 'other';
}

/** Listens on the window. Returns the function that stops listening. */
export function installShortcuts(state: AppState, actions: AppActions): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    // Overlays are modal and handle their own keys. Without a running engine there is nothing to control.
    if (state.ui.overlay.value || !['starting', 'running'].includes(state.status.value.kind)) return;
    const shortcut = matchShortcut(e, targetKind(e.target), state.sceneKeys.value);
    // Holding a key repeats only the single step, where repetition means slow motion.
    if (!shortcut || (e.repeat && e.key !== '.')) return;
    e.preventDefault();
    shortcut.run(state, actions, e.key);
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
