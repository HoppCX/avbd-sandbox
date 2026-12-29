import type { JSX } from 'preact';
import { useUi } from './context.ts';
import { IconButton, Modal } from './controls.tsx';
import { coarsePointer, finePointer, narrow } from './media.ts';
import { restartGuide } from './guide.ts';
import { BlockSolve } from './params.tsx';
import { SHORTCUTS, type ShortcutGroup } from './shortcuts.ts';

const GROUPS: readonly ShortcutGroup[] = ['Time', 'Tools', 'Panels', 'Plates'];
const POINTER: readonly [string, string][] = [
  ['Left button', 'Use the current tool'],
  ['Right button', 'Turn the camera; so does the left button on empty space'],
  ['Middle button, or Shift and right', 'Move the camera'],
  ['Wheel', 'Move closer or further away; pushes or pulls a body you hold'],
  ['Right button or Shift while holding', 'Turn the body you hold'],
  ['Second click on a tool', 'Opens its options'],
  ['Bar above the tools', 'Drag it to see the past; let go to live it again'],
  ['Double click, or F', 'Look at the spot under the cursor'],
  ['Arrow keys', 'Fly; so do W A S D Q E with the right button held'],
  ['Tab, then Enter', 'Use the tool in the middle of the view; fly to drag, Page Up and Down to push and pull'],
];
const TOUCH: readonly [string, string][] = [
  ['One finger', 'Uses the current tool; turns the view where the tool has nothing to work on'],
  ['Two fingers', 'Move the view and zoom, with any tool; push, pull and turn a body you hold'],
  ['Bar above the tools', 'Shows the past while it is dragged; the world goes on from where you let go'],
  ['Double tap', 'Looks at the spot under the finger'],
  ['Tap a tool twice', 'Opens its options'],
  ['Pull a sheet by its short line', 'Makes it higher, lower, or puts it away'],
];

export function HelpSheet(): JSX.Element {
  const { state } = useUi();
  const touch = coarsePointer.value;
  /** A phone is not told about keys. */
  const keys = finePointer.value || !touch;
  const close = () => void (state.ui.overlay.value = null);
  return (
    <Modal label="Help" class="sheet" onClose={close}>
      <div class="page">
        <header class="sheet-head sheet-hold"><h2>How to handle the apparatus</h2><IconButton icon="close" label="Close" shortcut="Esc" tip="below" onClick={close} /></header>
        <div class="help-columns">
          <section>
            {keys && <><h3>Mouse and keyboard</h3><Pairs rows={POINTER} /></>}
            {(touch || !narrow.value) && <><h3>Touch</h3><Pairs rows={TOUCH} /></>}
            <p class="aside">
              {keys
                ? 'Some plates take keys for themselves: W A S D and the arrows to steer, Space to act. Their captions say so, touch screens show buttons, and K still pauses.'
                : 'Some plates can be steered. They show a pad or a lever for each thumb, and a button if there is something to set off.'}
            </p>
            <p class="aside">A gamepad works as soon as a button on it is pressed: its sticks steer, and move the camera wherever a plate has no use for them.</p>
          </section>
          {keys && <section>
            {GROUPS.map((group) => (
              <div key={group}>
                <h3>{group}</h3>
                <dl class="shortcuts">
                  {SHORTCUTS.filter((s) => s.group === group).map((s) => <div key={s.keys}><dt><kbd>{s.keys}</kbd></dt><dd>{s.what}</dd></div>)}
                </dl>
              </div>
            ))}
          </section>}
        </div>
        <p class="sheet-foot"><button type="button" class="link" onClick={() => void (state.ui.overlay.value = 'about')}>What is this?</button> <button type="button" class="link" onClick={() => { close(); restartGuide(state); }}>What could I try?</button> <a class="link" href="./how-it-works.html">How does it work?</a></p>
      </div>
    </Modal>
  );
}

const Pairs = ({ rows }: { rows: readonly [string, string][] }): JSX.Element => (
  <dl class="pairs">{rows.map(([how, what]) => <div key={how}><dt>{how}</dt><dd>{what}</dd></div>)}</dl>
);

export function AboutSheet(): JSX.Element {
  const { state } = useUi();
  const close = () => void (state.ui.overlay.value = null);
  return (
    <Modal label="About" class="sheet is-about" onClose={close}>
      <div class="page">
        <header class="sheet-head sheet-hold"><h2>AVBD Sandbox</h2><IconButton icon="close" label="Close" shortcut="Esc" tip="below" onClick={close} /></header>
        <p class="lead">
          Augmented Vertex Block Descent simulates things that touch, hang, stack and break. It visits the bodies a few at a time and moves
          each one to where the forces on it balance, holding its neighbours still. Bodies that do not touch each other share a colour, and
          the GPU solves a whole colour at once. What must not give, such as a joint or a floor, is held by a force that is learned a little
          better with every pass and remembered from one frame to the next. That is why a chain can carry a ball fifty thousand times heavier
          than its links without stretching, in only a few passes.
        </p>
        <p><a href="./how-it-works.html">How it works</a>, step by step, in ten figures to play with.</p>
        <div class="display"><BlockSolve /><span class="ref">l. 20</span></div>
        <h3>Credit</h3>
        <p>
          The method is the work of Chris Giles, Elie Diaz and Cem Yuksel: <i>Augmented Vertex Block Descent</i>, ACM Transactions on
          Graphics 44, 4, Article 90 (2025). See their <a href="https://graphics.cs.utah.edu/research/projects/avbd/" target="_blank" rel="noreferrer">project page</a> and
          the paper at <a href="https://doi.org/10.1145/3731195" target="_blank" rel="noreferrer">doi:10.1145/3731195</a>.
        </p>
        <p>
          This is an independent implementation, written from the paper. It is not affiliated with or endorsed by the authors, contains none
          of their code, and any mistakes in it are its own.
        </p>
        <h3>Colophon</h3>
        <p>Collision detection, solver and renderer run on your GPU through WebGPU; nothing is sent anywhere. Released under the MIT licence. Set in Libertinus, the open family that continues Linux Libertine, in which the paper is printed.</p>
      </div>
    </Modal>
  );
}
