import type { JSX } from 'preact';
import type { InspectorTab } from '../app/state.ts';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { narrow } from './media.ts';
import { SolverTab } from './SolverTab.tsx';
import { ViewTab } from './ViewTab.tsx';
import { AlgorithmTab } from './AlgorithmTab.tsx';

const TABS: readonly { id: InspectorTab; name: string }[] = [
  { id: 'solver', name: 'Solver' },
  { id: 'view', name: 'View' },
  { id: 'algorithm', name: 'Algorithm' },
];

/** The tabs are always there; choosing the open one closes the panel. */
export function Inspector(): JSX.Element | null {
  const { inspector } = useUi().state.ui;
  const open = inspector.value;
  const small = narrow.value;
  if (small && !open) return null;

  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step || !open) return;
    const at = TABS.findIndex((t) => t.id === open);
    const next = TABS[(at + step + TABS.length) % TABS.length]!;
    inspector.value = next.id;
    e.preventDefault();
    document.getElementById(`tab-${next.id}`)?.focus();
  };

  return (
    <aside class={`inspector${open ? ` is-open is-${open}` : ''}`} aria-label="Inspector">
      <div class="tabs" role="tablist" onKeyDown={onKeyDown}>
        {TABS.map((t) => (
          <button
            key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={open === t.id} aria-controls={open === t.id ? 'inspector-panel' : undefined}
            tabIndex={open === t.id || !open ? 0 : -1}
            onClick={() => void (inspector.value = open === t.id && !small ? null : t.id)}
          >
            {t.name}
          </button>
        ))}
        {open && <IconButton icon="close" label="Close" shortcut={small ? undefined : 'I'} tip="below" onClick={() => void (inspector.value = null)} />}
      </div>
      {open && (
        <div class="inspector-panel slip" id="inspector-panel" role="tabpanel" aria-labelledby={`tab-${open}`} key={open}>
          {open === 'solver' ? <SolverTab /> : open === 'view' ? <ViewTab /> : <AlgorithmTab />}
        </div>
      )}
    </aside>
  );
}
