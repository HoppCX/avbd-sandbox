// Every keyboard shortcut, in one table that both the key handler and the help sheet read.
import { offeredRival } from '../app/compare.ts';
import { SPEEDS, type AppActions, type AppState, type ToolId } from '../app/state.ts';
import { narrow } from './media.ts';
import { setTheme } from './theme.ts';
import { chooseTool } from './tools.ts';
import type { SceneDef } from '../scene/types.ts';

export type ShortcutGroup = 'Time' | 'Tools' | 'View' | 'Scenes';

export interface Shortcut {
  /** As printed, each on a key of its own. */
  keys: readonly string[];
  what: string;
  group: ShortcutGroup;
  /** Compared with KeyboardEvent.key, letters in lower case. */
  match: readonly string[];
  /** Together with Ctrl, or Cmd on a Mac. */
  ctrl?: boolean;
  /** Holding the key repeats it. */
  repeats?: boolean;
  /** For keys that act as long as they are held: what happens when they are let go. */
  release?(state: AppState, actions: AppActions): void;
  run(state: AppState, actions: AppActions, key: string): void;
}

const tool = (keys: readonly string[], id: ToolId, what: string, match: readonly string[] = keys.map((k) => k.toLowerCase())): Shortcut => ({
  keys, what, group: 'Tools', match,
  run: (state, actions) => chooseTool(state, actions, id),
});

/** The neighbour of the current scene in the list, wrapping around. The exercises are a list of their own, and nobody gets into them by leafing. */
export function neighbour(state: AppState, offset: 1 | -1): SceneDef | undefined {
  const present = state.coming.value ?? state.scene.value, exercise = present?.category === 'exercises';
  const list = state.catalog.value.filter((d) => (d.category === 'exercises') === exercise);
  const at = list.findIndex((d) => d.id === present?.id);
  return list[(Math.max(at, offset > 0 ? -1 : 0) + offset + list.length) % list.length];
}

export function loadNeighbour(state: AppState, actions: AppActions, offset: 1 | -1): void {
  const next = neighbour(state, offset);
  if (next) actions.loadScene(next.id);
}

/** A step slower or faster. */
function changeSpeed(state: AppState, actions: AppActions, by: 1 | -1): void {
  const next = SPEEDS[SPEEDS.indexOf(state.speed.value) + by];
  if (next !== undefined) actions.setSpeed(next);
}

export const SHORTCUTS: readonly Shortcut[] = [
  { keys: ['Space', 'K'], what: 'Pause or continue', group: 'Time', match: [' ', 'k'], run: (_, a) => a.togglePlay() },
  { keys: [',', '.'], what: 'A single step back, forward', group: 'Time', match: [',', '.'], repeats: true, run: (_, a, key) => (key === '.' ? a.step() : a.stepBack()) },
  { keys: ['\u2212', '='], what: 'Slower, faster', group: 'Time', match: ['-', '=', '+'], run: (s, a, key) => changeSpeed(s, a, key === '-' ? -1 : 1) },
  { keys: ['Hold Z'], what: 'Run time backwards; let go to live it again', group: 'Time', match: ['z'], run: (_, a) => a.rewind(true), release: (_, a) => a.rewind(false) },
  { keys: ['Ctrl Z'], what: 'Take back what a tool did last', group: 'Time', match: ['z'], ctrl: true, run: (_, a) => a.undo() },
  { keys: ['R'], what: 'Reset the scene', group: 'Time', match: ['r'], run: (_, a) => a.reset() },

  tool(['1', 'G'], 'grab', 'Grab and pull'),
  tool(['2', 'T'], 'throw', 'Throw a ball'),
  tool(['3', 'B'], 'blast', 'Blast, attract, vortex, wind'),
  tool(['4', 'X'], 'cut', 'Cut joints, cloth and springs'),
  tool(['5'], 'spawn', 'Spawn a body'),
  tool(['6', 'L'], 'link', 'Link two bodies'),
  tool(['7', 'Del'], 'remove', 'Remove a body', ['7', 'delete', 'backspace']),
  { keys: ['E', 'Q'], what: 'Turn, tip the piece to be spawned', group: 'Tools', match: ['e', 'q'], run: (s, a, key) => { if (s.tool.value === 'spawn') a.turnPiece(key.toLowerCase() === 'q'); } },
  { keys: ['Ctrl C'], what: 'Spawn copies of the body under the pointer', group: 'Tools', match: ['c'], ctrl: true, run: (_, a) => a.copyPiece() },

  { keys: ['C'], what: 'Reset the view', group: 'View', match: ['c'], run: (_, a) => a.resetCamera() },
  { keys: ['I'], what: 'Settings of scene, solver and view', group: 'View', match: ['i'], run: (s) => void (s.ui.inspector.value = s.ui.inspector.value ? null : 'scene') },
  { keys: ['M'], what: 'Measurements', group: 'View', match: ['m'], run: (s) => void (s.ui.instrumentsOpen.value = !s.ui.instrumentsOpen.value) },
  { keys: ['Y'], what: 'Compare: the same scene twice, solved by two methods', group: 'View', match: ['y'], run: (s, a) => { if (!s.lab.value) a.compare(s.compare.value ? null : offeredRival(s.scene.value)); } },
  { keys: ['V'], what: 'Switch between AVBD and VBD', group: 'View', match: ['v'], run: (s, a) => { if (!s.lab.value) a.setParam('method', s.params.value.method === 'avbd' ? 'vbd' : 'avbd'); } },
  { keys: ['N'], what: 'Dark or light', group: 'View', match: ['n'], run: (s, a) => setTheme(a, s.view.value.theme === 'day' ? 'night' : 'day') },
  { keys: ['U'], what: 'Sound on or off', group: 'View', match: ['u'], run: (s, a) => a.setSound(!s.sound.value) },
  { keys: ['H'], what: 'Hide or show the interface', group: 'View', match: ['h'], run: (s) => {
    s.ui.visible.value = !s.ui.visible.value;
    s.notice.value = s.ui.visible.value ? null : { text: 'Press H to bring the panels back.', tone: 'info' };
  } },
  {
    keys: ['Esc'], what: 'Close what is open', group: 'View', match: ['escape'],
    run: ({ ui }) => {
      if (ui.toolOptionsOpen.value) ui.toolOptionsOpen.value = false;
      else if (!ui.visible.value) ui.visible.value = true;
      else if (ui.instrumentsOpen.value) ui.instrumentsOpen.value = false;
      else if (ui.browser.value) ui.browser.value = false;
      else ui.inspector.value = null;
    },
  },
  { keys: ['?'], what: 'This sheet', group: 'View', match: ['?'], run: (s) => void (s.ui.overlay.value = 'help') },

  { keys: ['P'], what: 'All scenes', group: 'Scenes', match: ['p'], run: (s) => void (s.ui.browser.value = !s.ui.browser.value) },
  { keys: ['[', ']'], what: 'Previous, next scene', group: 'Scenes', match: ['[', ']'], run: (s, a, key) => loadNeighbour(s, a, key === ']' ? 1 : -1) },
  { keys: ['Ctrl S'], what: 'Save the scene as it is, as a file', group: 'Scenes', match: ['s'], ctrl: true, run: (_, a) => a.saveWorld() },
  { keys: ['Ctrl O'], what: 'Open a saved scene', group: 'Scenes', match: ['o'], ctrl: true, run: (_, a) => a.openWorld() },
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
    if (state.ui.overlay.value || (narrow.value && state.ui.browser.value) || !['starting', 'running'].includes(state.status.value.kind)) return;
    const shortcut = matchShortcut(e, targetKind(e.target), state.sceneKeys.value);
    if (!shortcut || (e.repeat && !shortcut.repeats)) return;
    // Text that has been marked is what one wants to copy.
    if (shortcut.ctrl && e.key.toLowerCase() === 'c' && String(window.getSelection())) return;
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
