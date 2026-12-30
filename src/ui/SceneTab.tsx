import type { JSX } from 'preact';
import { OFFERS, PLAIN_VBD } from '../app/compare.ts';
import { findExercise } from '../exercises/list.ts';
import { useUi } from './context.ts';
import { hintFor } from './format.ts';
import { coarsePointer, narrow } from './media.ts';
import { SceneOptions } from './SceneOptions.tsx';

/** What there is to do in this scene: what to try, what to set, and what to compare it with. */
export function SceneTab(): JSX.Element {
  const { state, actions } = useUi(), def = state.scene.value;
  if (!def) return <div class="scroll" />;
  const hint = hintFor(def, coarsePointer.value), offer = OFFERS[def.id], comparing = state.compare.value !== null;
  // Where the caption has stepped back or has no room, this is the place to read it.
  const text = narrow.value || !hint ? findExercise(def.id)?.text ?? def.caption : null;
  return (
    <div class="scroll scene-tab">
      <section class="section">
        <h3>{text ? def.title : 'What to try'}</h3>
        {text && <p class="scene-text">{text}</p>}
        {hint && <p class="scene-text">{hint}</p>}
      </section>
      {(def.options?.length ?? 0) > 0 && (
        <section class="section">
          <h3>Settings</h3>
          <SceneOptions />
        </section>
      )}
      {!state.lab.value && !state.exercise.value && (
        <section class="section">
          <h3>Compare</h3>
          <p class="scene-text">{offer?.fate ?? 'The same scene twice in one picture, solved by AVBD and by plain VBD, the method it extends.'}</p>
          <button type="button" class="button" onClick={() => actions.compare(comparing ? null : offer?.rival ?? PLAIN_VBD)}>{comparing ? 'Stop comparing' : offer && offer.rival.by !== 'method' ? 'Compare two settings' : 'Compare with plain VBD'}</button>
        </section>
      )}
      {def.figure && <section class="section"><p class="aside">{state.lab.value ? 'Reproduces' : 'After'} {def.figure} of <a href="https://doi.org/10.1145/3731195" target="_blank" rel="noreferrer">Giles, Diaz and Yuksel, 2025</a>.</p></section>}
    </div>
  );
}
