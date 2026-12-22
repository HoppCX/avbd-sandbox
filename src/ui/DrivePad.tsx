import type { JSX } from 'preact';
import { useSignal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { useUi } from './context.ts';

/** What the scene's own keys do, for touch screens: a thumb pad for steering and a button for its action. The pad reports -1..1 per axis and springs back when released. */
export function DrivePad(): JSX.Element {
  const { state, actions } = useUi();
  const keys = state.sceneKeys.value;
  const at = useSignal({ x: 0, y: 0 });
  const action = useSignal(false);
  // Taken away under the thumb, for example by a sheet, the pad lets go.
  useEffect(() => () => actions.drive(0, 0, false), []);
  const report = (x: number, y: number) => {
    at.value = { x, y };
    actions.drive(x, y, action.value);
  };
  const track = (e: PointerEvent & { currentTarget: HTMLDivElement }) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * 2 - 1;
    const y = 1 - ((e.clientY - box.top) / box.height) * 2;
    const length = Math.max(1, Math.hypot(x, y));
    report(x / length, y / length);
  };
  const press = (down: boolean) => {
    action.value = down;
    actions.drive(at.value.x, at.value.y, down);
  };
  return (
    <div class="drive">
      {keys.includes('w') && <div
        class="drive-pad" role="application" aria-label="Steering pad"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); track(e); }}
        onPointerMove={track} onLostPointerCapture={() => report(0, 0)}
      >
        <i style={{ transform: `translate(${at.value.x * 38}px, ${-at.value.y * 38}px)` }} />
      </div>}
      {keys.includes(' ') && <button type="button" class="drive-action" aria-label="Action" onPointerDown={() => press(true)} onPointerUp={() => press(false)} onPointerCancel={() => press(false)}>Act</button>}
    </div>
  );
}
