import type { JSX } from 'preact';
import { useUi } from './context.ts';
import { IconButton, Modal } from './controls.tsx';
import { coarsePointer, finePointer } from './media.ts';
import { BlockSolve } from './params.tsx';
import { SHORTCUTS, type ShortcutGroup } from './shortcuts.ts';

const POINTER: readonly [string, string][] = [
  ['Drag a body', 'Use the tool, by default to pull'],
  ['Drag empty space', 'Orbit; with Shift, move the view'],
  ['Right drag, or Alt and drag', 'Orbit from anywhere; with Shift, move'],
  ['Wheel or pinch', 'Zoom to the pointer; reels in a body you hold'],
  ['Double click, or F', 'Look at that spot; on empty space, reset the view'],
  ['W A S D, Q E, arrows', 'Fly'],
  ['Right button while holding', 'Turn the body you hold'],
  ['Click a tool again', 'Its options'],
  ['Line above the dock', 'Drag it to go back in time'],
  ['Tab, then Enter', 'Use the tool in the middle of the view'],
];
const TOUCH: readonly [string, string][] = [
  ['Drag a body', 'Use the tool, by default to pull'],
  ['Drag empty space', 'Orbit'],
  ['Two fingers', 'Move and zoom; turn and reel in a body you hold'],
  ['Double tap', 'Look at that spot; on empty space, reset the view'],
  ['Tap a tool again', 'Its options'],
  ['Line above the dock', 'Drag it to go back in time'],
];

export function HelpSheet(): JSX.Element {
  const { state } = useUi();
  const touch = coarsePointer.value;
  /** A phone is not told about keys. */
  const keys = finePointer.value || !touch;
  const close = () => void (state.ui.overlay.value = null);
  const group = (name: ShortcutGroup): JSX.Element => (
    <div key={name}>
      <h3>{name}</h3>
      <dl class="shortcuts">{SHORTCUTS.filter((s) => s.group === name).map((s) => <div key={s.what}><dt>{s.keys.map((k) => <kbd key={k}>{k}</kbd>)}</dt><dd>{s.what}</dd></div>)}</dl>
    </div>
  );
  return (
    <Modal label="Controls" class="sheet" onClose={close}>
      <div class="page">
        <header class="sheet-head sheet-hold"><h2>Controls</h2><IconButton icon="close" label="Close" shortcut="Esc" tip="below" onClick={close} /></header>
        <div class="help-columns">
          <section>
            <h3>{keys ? 'Pointer' : 'Touch'}</h3>
            <Pairs rows={keys ? POINTER : TOUCH} />
            <p class="aside">
              {keys
                ? 'Some scenes are steered with W A S D and the arrows, and act on Space. They show their keys; K still pauses.'
                : 'Some scenes are steered. They show a pad for each thumb, and a button if there is something to set off.'}
              {' '}A gamepad works as soon as one of its buttons is pressed.
            </p>
          </section>
          {keys && <section>{group('Time')}{group('Tools')}</section>}
          {keys && <section>{group('View')}{group('Scenes')}</section>}
        </div>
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
        <p><a href="./how-it-works.html">How it works</a>, step by step, in ten interactive figures.</p>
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
        <p>Collision detection, solver and renderer run on your GPU through WebGPU; nothing is sent anywhere. Released under the MIT licence. Set in Geist and in Libertinus, which continues the typeface of the paper.</p>
      </div>
    </Modal>
  );
}
