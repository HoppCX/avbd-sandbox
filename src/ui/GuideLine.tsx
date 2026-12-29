import type { JSX } from 'preact';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { closeGuide, presentLine } from './guide.ts';
import { roomy } from './media.ts';

/** One line on what to try next, until it has been tried. */
export function GuideLine(): JSX.Element | null {
  const { state, actions } = useUi();
  const { ui } = state;
  const line = presentLine(state);
  if (!line || !ui.visible.value || ui.toolOptionsOpen.value || ui.instrumentsOpen.value || (ui.inspector.value && !roomy.value)) return null;
  const { action } = line;
  return (
    <div class="guide slip" key={line.step + (action ? 1 : 0)}>
      <p>{line.text}{action && <> <button type="button" class="link" onClick={() => action.run(actions)}>{action.label}</button></>}</p>
      <IconButton icon="close" label="No more suggestions" onClick={closeGuide} />
    </div>
  );
}
