// What to try next, one line at a time: whoever has never heard of the method pulls, throws, and then sees what it is good for by comparing. Every
// step ends with the deed itself or after a while, is never shown twice in the same browser, and closing one ends them all.
import { computed, effect, signal } from '@preact/signals';
import { OFFERS, PLAIN_VBD } from '../app/compare.ts';
import type { AppActions, AppState } from '../app/state.ts';
import { figureLabel } from './format.ts';
import { coarsePointer, narrow } from './media.ts';
import { loadNeighbour, neighbour } from './shortcuts.ts';

export const STEPS = ['pull', 'throw', 'compare', 'divide', 'leaf'] as const;
export type Step = (typeof STEPS)[number];

export interface Suggestion {
  step: Step;
  text: string;
  action?: { label: string; run(actions: AppActions): void };
}

const KEY = 'avbd.guide';
/** Milliseconds: to look at what one has just done, and after which a line has been read or never will be. */
const PAUSE = 1600;
const LASTS = 45_000, LASTS_SMALL = 9000;

/** What there is to take hold of, where "a body" would be a strange name for it. */
const GRIPS: Readonly<Record<string, string>> = {
  wall: 'Take hold of a brick and tear it out.', bridge: 'Take hold of a plank and pull.', flag: 'Take hold of the cloth and pull.', curtain: 'Take hold of the cloth and pull.',
  cards: 'Take hold of a card and pull it out.', ragdolls: 'Pick somebody up by the hand.', chainmail: 'Take hold of a ring and pull.', arch: 'Take hold of the keystone and pull.',
};

/** The next line for the plate on the page, or null if there is nothing to add. */
export function suggest(state: AppState, done: ReadonlySet<Step>): Suggestion | null {
  const def = state.scene.value;
  if (!def || state.lab.value || state.tour.value || state.exercise.value) return null;
  const touch = coarsePointer.value;
  // The pad for steering needs the room, and tells what to do by itself.
  if (touch && state.sceneKeys.value.length > 0) return null;
  if (!done.has('pull')) {
    const text = `${GRIPS[def.id] ?? 'Take hold of anything and pull.'} Empty space turns the view${touch ? ', two fingers move and zoom' : ''}.`;
    // In a large window the masthead has the way there.
    return narrow.value ? { step: 'pull', text, action: { label: 'Or take the tour', run: () => void (location.hash = '#tour') } } : { step: 'pull', text };
  }
  if (!done.has('throw')) {
    return state.tool.value === 'throw'
      ? { step: 'throw', text: `${touch ? 'Tap' : 'Click'} where the ball should go. Hold to throw it harder.` }
      : { step: 'throw', text: 'Now throw something at it.', action: { label: 'Take the ball', run: (a) => a.setTool('throw') } };
  }
  if (!done.has('compare') && !state.compare.value) {
    const offer = OFFERS[def.id];
    if (offer?.rival.by === 'method') return { step: 'compare', text: 'Why a new method?', action: { label: 'See the same with the old one', run: (a) => a.compare(PLAIN_VBD) } };
  }
  if (state.compare.value) return done.has('divide') ? null : { step: 'divide', text: 'Drag the line to see more of one side. What you do to one happens to both.' };
  const next = neighbour(state, 1);
  if (done.has('leaf') || !next) return null;
  return { step: 'leaf', text: `Next, ${figureLabel(next, state.catalog.value)}:`, action: { label: next.title, run: (a) => loadNeighbour(state, a, 1) } };
}

/** What this browser has seen of it. */
const done = signal<ReadonlySet<Step>>(new Set());
/** The step whose line is on the page. */
const shown = signal<Step | null>(null);

function finish(...steps: readonly Step[]): void {
  if (steps.every((s) => done.peek().has(s))) return;
  done.value = new Set([...done.peek(), ...steps]);
  save();
}

function save(): void {
  try {
    localStorage.setItem(KEY, [...done.peek()].join(' '));
  } catch {
    // Then the same lines come again next time.
  }
}

function recall(): ReadonlySet<Step> {
  try {
    const words = localStorage.getItem(KEY)?.split(' ') ?? [];
    return new Set(STEPS.filter((s) => words.includes(s)));
  } catch {
    return new Set();
  }
}

/** The line to print now. */
export function presentLine(state: AppState): Suggestion | null {
  if (shown.value === null) return null;
  const now = suggest(state, done.value);
  return now?.step === shown.value ? now : null;
}

/** Nothing more, ever. */
export const closeGuide = (): void => finish(...STEPS);

/** From the beginning, for whoever asks. */
export function restartGuide(state: AppState): void {
  state.used.value = new Set();
  done.value = new Set();
  save();
}

/** Follows what the visitor does. */
export function installGuide(state: AppState): () => void {
  done.value = recall();
  let first: string | null = null, divider = state.divider.peek();
  const running = computed(() => state.ready.value && !state.loading.value && !state.coming.value && !state.ui.overlay.value);
  const step = computed(() => (running.value ? suggest(state, done.value)?.step ?? null : null));
  const stops = [
    effect(() => {
      if (state.used.value.has('grab')) finish('pull');
      // Who throws has found out about the tools.
      if (state.used.value.has('throw')) finish('pull', 'throw');
    }),
    effect(() => { if (state.compare.value) finish('compare'); }),
    effect(() => {
      const at = state.divider.value;
      if (!state.compare.value) divider = at;
      else if (Math.abs(at - divider) > 0.03) finish('divide');
    }),
    effect(() => {
      const id = state.scene.value?.id ?? null;
      // The tour turns the plates by itself.
      if (state.tour.value) first = null;
      else first ??= id;
      if (first !== null && id !== first) finish('leaf');
    }),
    effect(() => {
      const next = step.value;
      shown.value = null;
      if (!next) return;
      let timer = window.setTimeout(() => {
        shown.value = next;
        timer = window.setTimeout(() => finish(next), narrow.peek() ? LASTS_SMALL : LASTS);
      }, PAUSE);
      return () => clearTimeout(timer);
    }),
  ];
  return () => { for (const stop of stops) stop(); };
}
