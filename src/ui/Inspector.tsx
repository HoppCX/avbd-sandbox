import type { JSX } from 'preact';
import type { InspectorTab } from '../app/state.ts';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { later } from './later.tsx';
import { useLinger } from './linger.ts';
import { narrow } from './media.ts';
import { SheetGrip, useSheet } from './sheet.tsx';
import { SceneTab } from './SceneTab.tsx';

const SolverTab = later(() => import('./SolverTab.tsx').then((m) => m.SolverTab));

const ViewTab = later(() => import('./ViewTab.tsx').then((m) => m.ViewTab));
const AlgorithmTab = later(() => import('./AlgorithmTab.tsx').then((m) => m.AlgorithmTab));

const TABS: readonly { id: InspectorTab; name: string }[] = [
  { id: 'scene', name: 'Scene' },
  { id: 'solver', name: 'Solver' },
  { id: 'view', name: 'View' },
  { id: 'algorithm', name: 'Algorithm' },
];

/** Everything that can be set, in four parts. */
export function Inspector(): JSX.Element | null {
  const { inspector } = useUi().state.ui;
  const [open, leaving] = useLinger(inspector.value);
  const small = narrow.value;
  const sheet = useSheet<HTMLElement>(open !== null, () => void (inspector.value = null));
  if (!open) return null;

  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const at = TABS.findIndex((t) => t.id === open);
    const next = TABS[(at + step + TABS.length) % TABS.length]!;
    inspector.value = next.id;
    e.preventDefault();
    document.getElementById(`tab-${next.id}`)?.focus();
  };

  return (
    <aside class={`inspector slip is-open is-${open}${leaving ? ' is-leaving' : ''}`} aria-label="Inspector" ref={sheet}>
      <SheetGrip />
      <div class="tabs sheet-hold" role="tablist" onKeyDown={onKeyDown}>
        {TABS.map((t) => (
          <button
            key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={open === t.id} aria-controls={open === t.id ? 'inspector-panel' : undefined}
            tabIndex={open === t.id ? 0 : -1} onClick={() => void (inspector.value = t.id)}
          >
            {t.name}
          </button>
        ))}
        {small && <IconButton icon="close" label="Close" tip="below" onClick={() => void (inspector.value = null)} />}
      </div>
      <div class="inspector-panel" id="inspector-panel" role="tabpanel" aria-labelledby={`tab-${open}`} key={open}>
        {open === 'scene' ? <SceneTab /> : open === 'solver' ? <SolverTab /> : open === 'view' ? <ViewTab /> : <AlgorithmTab />}
      </div>
    </aside>
  );
}
