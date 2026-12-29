// Every keyboard shortcut, in one table that both the key handler and the help sheet read.
import { offeredRival } from '../app/compare.ts';
import { usableTools, type AppActions, type AppState, type ToolId } from '../app/state.ts';
import type { SceneDef } from '../scene/types.ts';

export type ShortcutGroup = 'Time' | 'Tools' | 'Panels' | 'Plates';

export interface Shortcut {
  /** As printed. */
  keys: string;
  what: string;
  group: ShortcutGroup;
  /** Compared with KeyboardEvent.key, letters in lower case. */
  match: readonly string[];
  /** Together with Ctrl, or Cmd on a Mac. */
  ctrl?: boolean;
  /** For keys that act as long as they are held: what happens when they are let go. */
  release?(state: AppState, actions: AppActions): void;
  run(state: AppState, actions: AppActions, key: string): void;
}

const tool = (keys: string, id: ToolId, what: string, match: readonly string[] = [keys.toLowerCase()]): Shortcut => ({
  keys, what, group: 'Tools', match,
  run: (state, actions) => {
    if (usableTools(state)?.includes(id) === false) return;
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
  { keys: ',', what: 'Go back a single step', group: 'Time', match: [','], run: (_, a) => a.stepBack() },
  { keys: 'Hold Z', what: 'Run time backwards; let go to live it again', group: 'Time', match: ['z'], run: (_, a) => a.rewind(true), release: (_, a) => a.rewind(false) },
  { keys: 'Hold Q', what: 'Slow motion', group: 'Time', match: ['q'], run: (_, a) => a.slowDown(true), release: (_, a) => a.slowDown(false) },
  { keys: 'Ctrl Z', what: 'Take back what a tool did last', group: 'Time', match: ['z'], ctrl: true, run: (_, a) => a.undo() },
  { keys: 'R', what: 'Reset the scene', group: 'Time', match: ['r'], run: (_, a) => a.reset() },
  { keys: 'U', what: 'Sound on or off', group: 'Time', match: ['u'], run: (s, a) => a.setSound(!s.sound.value) },

  tool('G', 'grab', 'Grab and pull'),
  tool('T', 'throw', 'Throw a ball'),
  tool('S', 'spawn', 'Spawn a body'),
  tool('B', 'blast', 'Blast, attract, vortex, wind'),
  tool('X', 'cut', 'Cut joints, cloth and springs'),
  tool('L', 'link', 'Link two bodies'),
  tool('Del', 'remove', 'Remove a body', ['delete', 'backspace']),

  { keys: 'E', what: 'Turn the next piece; with Shift, tip it over', group: 'Tools', match: ['e'], run: (_, a, key) => a.turnPiece(key === 'E') },
  { keys: 'D', what: 'Copy the piece under the pointer', group: 'Tools', match: ['d'], run: (_, a) => a.copyPiece() },

  { keys: 'I', what: 'Show or hide the inspector', group: 'Panels', match: ['i'], run: (s) => void (s.ui.inspector.value = s.ui.inspector.value ? null : 'solver') },
  { keys: 'M', what: 'Enlarge the measurements', group: 'Panels', match: ['m'], run: (s) => void (s.ui.instrumentsOpen.value = !s.ui.instrumentsOpen.value) },
  { keys: 'V', what: 'Switch between AVBD and VBD', group: 'Panels', match: ['v'], run: (s, a) => { if (!s.lab.value) a.setParam('method', s.params.value.method === 'avbd' ? 'vbd' : 'avbd'); } },
  { keys: 'Y', what: 'Divide the picture: this plate, and beside it the same with plain VBD', group: 'Panels', match: ['y'], run: (s, a) => { if (!s.lab.value) a.compare(s.compare.value ? null : offeredRival(s.scene.value)); } },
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

  { keys: 'Ctrl S', what: 'Save the world as it is, as a file', group: 'Plates', match: ['s'], ctrl: true, run: (_, a) => a.saveWorld() },
  { keys: 'Ctrl O', what: 'Open a saved world', group: 'Plates', match: ['o'], ctrl: true, run: (_, a) => a.openWorld() },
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
  if (press.altKey || target === 'text') return null;
  const ctrl = press.ctrlKey || press.metaKey;
  const key = press.key.toLowerCase();
  if (target === 'button' && key === ' ') return null;
  if (!ctrl && sceneKeys.includes(key)) return null;
  return SHORTCUTS.find((s) => s.match.includes(key) && (s.ctrl ?? false) === ctrl) ?? null;
}

function targetKind(target: EventTarget | null): KeyTarget {
  if (!(target instanceof HTMLElement)) return 'other';
  if (target instanceof HTMLInputElement) return target.type === 'range' ? 'other' : target.type === 'checkbox' || target.type === 'radio' ? 'button' : 'text';
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return 'text';
  return target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement ? 'button' : 'other';
}

/** Listens on the window. Returns the function that stops listening. */
export function installShortcuts(state: AppState, actions: AppActions): () => void {
  /** What is being held, by its key. */
  const held = new Map<string, Shortcut>();
  const letGo = (key: string): void => {
    held.get(key)?.release!(state, actions);
    held.delete(key);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // Overlays are modal and handle their own keys. Without a running engine there is nothing to control.
    if (state.ui.overlay.value || !['starting', 'running'].includes(state.status.value.kind)) return;
    const shortcut = matchShortcut(e, targetKind(e.target), state.sceneKeys.value);
    // Holding a key repeats only the single step, where repetition means slow motion.
    if (!shortcut || (e.repeat && e.key !== '.' && e.key !== ',')) return;
    e.preventDefault();
    if (shortcut.release) held.set(e.key.toLowerCase(), shortcut);
    shortcut.run(state, actions, e.key);
  };
  const onKeyUp = (e: KeyboardEvent): void => letGo(e.key.toLowerCase());
  // A window that loses the focus is not told about keys any more.
  const onBlur = (): void => [...held.keys()].forEach(letGo);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
  };
}
