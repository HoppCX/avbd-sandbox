import type { JSX } from 'preact';
import { useRef } from 'preact/hooks';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { endWelcome } from './Welcome.tsx';

/** Seconds that the bar spans at least, so that it is not all thumb when a scene has just begun. */
const SPAN = 10;
/** Seconds per press of an arrow key. */
const NUDGE = 0.25;

const seconds = (s: number): string => `\u2212${s.toFixed(1)}\u2009s`;

/**
 * The past as an axis along the upper edge of the dock: one tick per second, the present at the right end. Dragging shows the world as it was;
 * letting go lets it go on from there.
 */
export function TimeBar(): JSX.Element | null {
  const { state, actions } = useUi();
  const bar = useRef<HTMLDivElement>(null);
  /** Where the hand has taken hold: the span stays as it is until it lets go. */
  const hold = useRef<{ span: number } | null>(null);
  const past = state.past.value;
  if (!past) return null;
  const total = past.behind + past.ahead, span = hold.current?.span ?? Math.max(SPAN, total);
  const at = (e: PointerEvent): number => {
    const box = bar.current!.getBoundingClientRect();
    return Math.min(total, Math.max(0, (1 - (e.clientX - box.left) / box.width) * span));
  };
  const onDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    endWelcome(state.ui);
    hold.current = { span };
    bar.current!.setPointerCapture(e.pointerId);
    actions.scrub(at(e));
  };
  const onMove = (e: PointerEvent): void => { if (hold.current) actions.scrub(at(e)); };
  const onUp = (): void => {
    if (!hold.current) return;
    hold.current = null;
    actions.scrub(null);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    const by = { ArrowLeft: NUDGE, ArrowRight: -NUDGE, PageUp: 1, PageDown: -1, Home: total, End: -total }[e.key];
    if (by === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    // A keyboard cannot hold the bar still, so the world waits until it is told to go on.
    state.playing.value = false;
    actions.scrub(Math.min(total, Math.max(0, past.ahead + by)));
    actions.scrub(null);
  };
  const away = past.ahead > 0.02;
  return (
    <div
      class={`time-bar${away ? ' is-away' : ''}`} ref={bar} role="slider" tabIndex={0} aria-label="Time"
      aria-valuemin={-Math.round(total * 10) / 10} aria-valuemax={0} aria-valuenow={-Math.round(past.ahead * 10) / 10}
      aria-valuetext={away ? `${past.ahead.toFixed(1)} seconds ago` : 'now'}
      style={{ '--reach': total / span, '--ahead': past.ahead / span, '--seconds': span }}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onKeyDown={onKeyDown}
    >
      <div class="time-axis" />
      <div class="time-thumb">{away && <span class="time-label">{seconds(past.ahead)}</span>}</div>
    </div>
  );
}

/** Runs the world backwards while it is pressed, like the key. */
export function RewindButton(): JSX.Element {
  const { state, actions } = useUi();
  const press = (e: { preventDefault(): void }): void => {
    e.preventDefault();
    endWelcome(state.ui);
    actions.rewind(true);
  };
  const letGo = (): void => actions.rewind(false);
  const isPress = (e: KeyboardEvent): boolean => e.key === 'Enter' || e.key === ' ';
  return (
    <span
      class="rewind" onPointerDown={press} onPointerUp={letGo} onPointerLeave={letGo} onPointerCancel={letGo} onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => { if (isPress(e) && !e.repeat) press(e); }} onKeyUp={(e) => { if (isPress(e)) letGo(); }} onBlurCapture={letGo}
    >
      <IconButton icon="rewind" label="Hold to rewind" shortcut="Z" disabled={state.past.value === null} onClick={() => undefined} />
    </span>
  );
}

/** What the hand feels, next to the pointer. */
export function Tag(): JSX.Element | null {
  const tag = useUi().state.tag.value;
  if (!tag) return null;
  return <div class="tag" style={{ translate: `${tag.x}px ${tag.y}px` }} aria-hidden="true">{tag.text}</div>;
}
