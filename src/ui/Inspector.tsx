import type { JSX } from 'preact';
import type { InspectorTab } from '../app/state.ts';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { later } from './later.tsx';
import { useLinger } from './linger.ts';
import { narrow } from './media.ts';
import { SheetGrip, useSheet } from './sheet.tsx';
import { SolverTab } from './SolverTab.tsx';

const ViewTab = later(() => import('./ViewTab.tsx').then((m) => m.ViewTab));
const AlgorithmTab = later(() => import('./AlgorithmTab.tsx').then((m) => m.AlgorithmTab));

const TABS: readonly { id: InspectorTab; name: string }[] = [
  { id: 'solver', name: 'Solver' },
  { id: 'view', name: 'View' },
  { id: 'algorithm', name: 'Algorithm' },
];

/** The tabs are always there; choosing the open one closes the panel. */
export function Inspector(): JSX.Element | null {
  const { inspector } = useUi().state.ui;
  const [open, leaving] = useLinger(inspector.value);
  const small = narrow.value;
  const sheet = useSheet<HTMLElement>(open !== null, () => void (inspector.value = null));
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
    <aside class={`inspector${open ? ` is-open is-${open}` : ''}${leaving ? ' is-leaving' : ''}`} aria-label="Inspector" ref={sheet}>
      <SheetGrip />
      <div class="tabs sheet-hold" role="tablist" onKeyDown={onKeyDown}>
        {TABS.map((t) => (
          <button
            key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={open === t.id} aria-controls={open === t.id ? 'inspector-panel' : undefined}
            tabIndex={open === t.id || !open ? 0 : -1}
            onClick={() => void (inspector.value = inspector.value === t.id && !small ? null : t.id)}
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
