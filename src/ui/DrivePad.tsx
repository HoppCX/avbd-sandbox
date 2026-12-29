import type { JSX } from 'preact';
import { useSignal, type Signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { shape } from '../app/gamepad.ts';
import { useUi } from './context.ts';
import { Ends, Names, type Levers } from './Helm.tsx';

interface At { x: number; y: number }
/** Pixels between the edge of a pad and its handle when that is all the way out. */
const RIM = 3;

/** What the scene's own keys do, for touch screens: a pad or a lever for each thumb and a button for the action. They report -1..1 per axis and spring back when released. */
export function DrivePad(): JSX.Element {
  const { state, actions } = useUi();
  const { left, right, action } = state.controls.value;
  const now = { left: useSignal<At>({ x: 0, y: 0 }), right: useSignal<At>({ x: 0, y: 0 }), action: useSignal(false) };
  const report = (): void => {
    const l = shape(now.left.value.x, now.left.value.y), r = shape(now.right.value.x, now.right.value.y);
    actions.drive(l.x, l.y, now.action.value, r.x, r.y);
  };
  // Taken away under the thumbs, for example by a sheet, they let go.
  useEffect(() => () => actions.drive(0, 0, false), []);
  const press = (down: boolean): void => {
    now.action.value = down;
    report();
  };
  return (
    <div class="drive">
      {left && <Pad side="left" levers={left} at={now.left} onMove={report} />}
      {(right || action) && (
        <div class={`drive-right${right && !right.x ? ' is-beside' : ''}`}>
          {action && <button
            type="button" class={`drive-action${now.action.value ? ' is-down' : ''}`}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); press(true); }} onLostPointerCapture={() => press(false)}
          >{action}</button>}
          {right && <Pad side="right" levers={right} at={now.right} onMove={report} />}
        </div>
      )}
    </div>
  );
}

/** Round where both axes do something, a slot where only one does. */
function Pad({ side, levers, at, onMove }: { side: 'left' | 'right'; levers: Levers; at: Signal<At>; onMove: () => void }): JSX.Element {
  const handle = useRef<HTMLElement>(null);
  /** The finger that has it. */
  const finger = useRef<number | null>(null);
  const set = (x: number, y: number): void => {
    at.value = { x, y };
    onMove();
  };
  const track = (e: PointerEvent & { currentTarget: HTMLDivElement }): void => {
    if (e.pointerId !== finger.current) return;
    const box = e.currentTarget.getBoundingClientRect(), size = handle.current!.offsetWidth;
    const way = (from: number, length: number): number => (from - length / 2) / (length / 2 - size / 2 - RIM);
    const x = levers.x ? way(e.clientX - box.left, box.width) : 0, y = levers.y ? -way(e.clientY - box.top, box.height) : 0;
    const length = Math.max(1, Math.hypot(x, y));
    set(x / length, y / length);
  };
  const { x, y } = at.value;
  return (
    <div class={`drive-lever is-${side}`}>
      <div
        class={`drive-pad ${levers.x && levers.y ? 'is-round' : levers.y ? 'is-upright' : 'is-level'}${x !== 0 || y !== 0 ? ' is-held' : ''}`}
        role="application" aria-label={[levers.y, levers.x].map((l) => l && `${l.label}: ${l.ends[1]}, ${l.ends[0]}`).filter(Boolean).join('; ')} style={{ '--x': x, '--y': -y }}
        onPointerDown={(e) => {
          if (finger.current !== null) return;
          finger.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          track(e);
        }}
        onPointerMove={track}
        onLostPointerCapture={(e) => {
          if (e.pointerId !== finger.current) return;
          finger.current = null;
          set(0, 0);
        }}
      >
        <Ends levers={levers} at={at.value} />
        <i ref={handle} />
      </div>
      <Names levers={levers} />
    </div>
  );
}
