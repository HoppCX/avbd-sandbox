import { useSignal } from '@preact/signals';
import type { ComponentChildren, JSX } from 'preact';
import { useEffect } from 'preact/hooks';
import { LONGEST_LINK } from '../app/state.ts';
import { useUi } from './context.ts';
import { IconButton, Modal } from './controls.tsx';
import { formatBytes } from './format.ts';
import { Icon, type IconName } from './icons.tsx';
import { coarsePointer } from './media.ts';

/**
 * Everything that takes the running world elsewhere. The state is the one of the moment at which the sheet was opened: nothing collapses while somebody
 * decides.
 */
export function KeepSheet(): JSX.Element {
  const { state, actions } = useUi();
  const close = () => void (state.ui.overlay.value = null);
  /** Undefined while it is being read back, 0 if there is nothing in it, null if it cannot be saved. */
  const length = useSignal<number | null | undefined>(undefined);
  useEffect(() => {
    void actions.holdWorld().then((n) => void (length.value = n));
    return () => actions.releaseWorld();
  }, []);
  const then = (act: () => void) => () => {
    act();
    close();
  };
  const def = state.scene.value, own = def?.category === 'own', titled = own && def.id !== 'blank', n = length.value, ready = typeof n === 'number' && n > 0, fits = ready && n <= LONGEST_LINK;
  const lab = n === null, fingers = coarsePointer.value, send = fingers && 'share' in navigator ? 'Send' : 'Copy';
  return (
    <Modal label="Save or share" class="sheet is-keep" onClose={close}>
      <div class="page">
        <header class="sheet-head"><h2>Save or share</h2><IconButton icon="close" label="Close" shortcut="Esc" tip="below" onClick={close} /></header>
        {titled && (
          <label class="world-title">
            <span>Title</span>
            <input type="text" maxLength={80} value={def.title} onChange={(e) => { actions.renameWorld(e.currentTarget.value); void actions.holdWorld(); }} />
          </label>
        )}
        <h3>As it is now</h3>
        {lab
          ? <p class="aside">Figures of the Lab compare solvers from the start and cannot be saved half way.</p>
          : (
            <>
              <Way icon="share" name={`${send} a link to it`} disabled={!fits} onClick={then(() => actions.copyWorld())}>
                {n === 0 ? 'There is nothing on this plate yet.' : !ready ? 'Reading the world back from the graphics card.'
                  : fits ? `The whole world is in the link, ${formatBytes(n)} long. No server ever sees it.`
                    : `This world is too large for a link: ${formatBytes(n)}, and ${formatBytes(LONGEST_LINK)} is the most. Save it as a file.`}
              </Way>
              <Way icon="save" name="Save it as a file" shortcut="Ctrl S" disabled={!ready} onClick={then(() => actions.saveWorld())}>Bodies, links, motion, settings and this view.{!fingers && ' Drop the file on this page to open it.'}</Way>
            </>
          )}
        {!own && (
          <>
            <h3>From the start</h3>
            <Way icon="reset" name={`${send} a link to this plate`} onClick={then(() => actions.shareLink())}>With your settings and this view, but nothing that happened since.</Way>
          </>
        )}
        <h3>Another world</h3>
        <Way icon="open" name="Open a file" shortcut="Ctrl O" onClick={then(() => actions.openWorld())}>{fingers ? 'One that was saved on this page, by you or by somebody else.' : 'Or drop one anywhere on this page, or paste a link.'}</Way>
      </div>
    </Modal>
  );
}

function Way({ icon, name, shortcut, disabled, onClick, children }: { icon: IconName; name: string; shortcut?: string; disabled?: boolean; onClick(): void; children: ComponentChildren }): JSX.Element {
  return (
    <button type="button" class="way" disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={24} />
      <span class="way-name">{name}{shortcut && <kbd>{shortcut}</kbd>}</span>
      <span class="way-what">{children}</span>
    </button>
  );
}
