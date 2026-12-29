// What the keys of a scene do, in words: its own, or plain ones for a scene that only lists its keys.
import type { Controls, Lever } from '../scene/types.ts';

export const STICKS = ['left', 'right'] as const;
/** The keys behind each stick: towards -1 and towards +1. */
export const STICK_KEYS = {
  left: { x: ['a', 'd'], y: ['s', 'w'] },
  right: { x: ['arrowleft', 'arrowright'], y: ['arrowdown', 'arrowup'] },
} as const;
const PLAIN: Readonly<Record<(typeof STICKS)[number], Readonly<Record<'x' | 'y', Lever>>>> = {
  left: { x: { label: 'Steer', ends: ['left', 'right'] }, y: { label: 'Drive', ends: ['back', 'forward'] } },
  right: { x: { label: 'Turn', ends: ['left', 'right'] }, y: { label: 'Lift', ends: ['down', 'up'] } },
};

/** Has a lever for every axis that the scene listens to, and none for the others. */
export function controlsOf(keys: readonly string[], named: Controls = {}): Controls {
  const controls: Controls = {};
  for (const stick of STICKS) {
    const levers: { x?: Lever; y?: Lever } = {};
    for (const axis of ['x', 'y'] as const) if (STICK_KEYS[stick][axis].some((key) => keys.includes(key))) levers[axis] = named[stick]?.[axis] ?? PLAIN[stick][axis];
    if (levers.x || levers.y) controls[stick] = levers;
  }
  if (keys.includes(' ')) controls.action = named.action ?? 'Act';
  const triggers = named.triggers ?? (named.left || named.right ? undefined : 'left');
  if (triggers && controls[triggers]?.y) controls.triggers = triggers;
  return controls;
}
