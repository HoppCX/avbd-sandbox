// The tools of the dock, what to do with each, and what happens when one is chosen.
import { usableTools, type AppActions, type AppState, type ConfigurableTool, type ToolId } from '../app/state.ts';
import { coarsePointer } from './media.ts';

export interface ToolInfo {
  id: ToolId;
  name: string;
  shortcut: string;
  /** What to do with it. Also the instruction in the options slip. */
  use: string;
  /** The same for while time stands still, if that makes a difference. */
  still?: string;
}

/** In the order of the dock, which is that of the number keys. What one plays with comes first, what one builds with after it. */
export const TOOLS: readonly ToolInfo[] = [
  { id: 'grab', name: 'Grab', shortcut: '1', use: 'Drag a body. The pull is a soft spring, so heavy things follow slowly. The wheel brings it closer, the right button turns it.', still: 'Drag a body to where it should be, with all that hangs on it. It snaps to what is there. Hold Shift to place it freely.' },
  { id: 'throw', name: 'Throw', shortcut: '2', use: 'Click to throw a ball at what is under the pointer. Hold to throw it harder.' },
  { id: 'blast', name: 'Blast', shortcut: '3', use: 'Click to push, pull or stir everything inside the radius.' },
  { id: 'cut', name: 'Cut', shortcut: '4', use: 'Draw a line across cloth, ropes, springs and joints. Everything marked comes apart when you let go.' },
  { id: 'spawn', name: 'Spawn', shortcut: '5', use: 'Click a surface to set a body on it. Hold to pour.', still: 'Click to set a piece, drag for a row or a tower. Pieces snap to each other. Hold Shift to place them freely. Ctrl C copies the one under the pointer.' },
  { id: 'link', name: 'Link', shortcut: '6', use: 'Drag from one body to another, or to empty space to pin it there. A hinge turns about the face you begin on.' },
  { id: 'remove', name: 'Remove', shortcut: '7', use: 'Click a body to take it out of the scene.' },
];

/** How to use a tool, in the words of the hand at work. A finger has no Shift and no keys. */
export function instruction(info: ToolInfo, playing: boolean): string {
  const use = playing ? info.use : info.still ?? info.use;
  return coarsePointer.value ? use.replace(/^Click/, 'Tap').replace(/ [^.]*\b(Shift|Ctrl|wheel)\b[^.]*\./g, '') : use;
}

const OPTIONS: Readonly<Record<ConfigurableTool, true>> = { throw: true, spawn: true, blast: true, link: true };
/** In an exercise some of them are given. */
export const hasOptions = (state: AppState, id: ToolId): id is ConfigurableTool => id in OPTIONS && !state.exercise.value?.info.options?.[id as ConfigurableTool];

/**
 * A tool is ready at the first press, and one line says how to use it: its options would only lie over what it is for. The second press opens them.
 */
export function chooseTool(state: AppState, actions: AppActions, id: ToolId): void {
  if (usableTools(state)?.includes(id) === false) return;
  const { toolOptionsOpen } = state.ui;
  const again = state.tool.value === id && hasOptions(state, id);
  toolOptionsOpen.value = again && !toolOptionsOpen.value;
  // The options begin with the same words, and whoever has used it knows them.
  state.notice.value = toolOptionsOpen.value || again || state.used.value.has(id) ? null : {
    text: instruction(TOOLS.find((t) => t.id === id)!, state.playing.value), tone: 'info',
    ...(hasOptions(state, id) ? { action: { label: 'Options', run: () => void (toolOptionsOpen.value = true) } } : {}),
  };
  actions.setTool(id);
}
