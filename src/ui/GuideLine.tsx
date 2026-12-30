import type { JSX } from 'preact';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { closeGuide, presentLine } from './guide.ts';

/** How to begin, for a first visit. */
export function GuideLine(): JSX.Element | null {
  const { state } = useUi(), { ui } = state, line = presentLine(state);
  if (!line || !ui.visible.value || ui.toolOptionsOpen.value || ui.instrumentsOpen.value) return null;
  return (
    <div class="guide slip">
      <p>{line} <a class="link" href="#tour" onClick={closeGuide}>Take the tour</a></p>
      <IconButton icon="close" label="Close" onClick={closeGuide} />
    </div>
  );
}
