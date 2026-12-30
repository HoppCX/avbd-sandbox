import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect } from 'preact/hooks';
import { EXERCISES, exerciseNumber } from '../exercises/list.ts';
import { scoreText } from '../exercises/score.ts';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { Marks } from './Exercise.tsx';

/** What came of it, and the ways on. */
export function ExerciseSlip(): JSX.Element | null {
  const { state, actions } = useUi(), now = state.exercise.value, closed = useSignal(false);
  const how = now?.outcome ? 'solved' : now?.lost ? 'lost' : '';
  // It comes again when something else comes of it.
  useEffect(() => { closed.value = false; }, [how, now?.info.id]);
  if (!now || !how || closed.value) return null;
  const { info, outcome, best, lost } = now, close = (): void => void (closed.value = true);
  if (!outcome) {
    return (
      <div class="result slip is-lost" role="status">
        <p class="result-head">{lost}</p>
        <p class="result-ways">
          <button type="button" class="link" onClick={() => actions.retry()}>{now.touched ? 'Take it back' : 'Rewind a little'}</button>
          <button type="button" class="link" onClick={() => actions.reset()}>Start afresh</button>
        </p>
        <IconButton icon="close" label="Close" onClick={close} />
      </div>
    );
  }
  const { score } = info, next = EXERCISES[exerciseNumber(info.id)], goal = outcome.marks === 3 ? null : outcome.marks === 2 ? score.three : score.two;
  const comment = now.rival !== null && outcome.value < now.rival - 0.05 ? `Better than ${scoreText(score, now.rival)}.` : goal !== null ? `${scoreText(score, goal)} ${goal === 1 ? 'earns' : 'earn'} ${outcome.marks === 2 ? 'three marks' : 'two'}.` : score.of === 'seconds' ? 'A steady hand.' : 'It cannot be done much better.';
  return (
    <div class="result slip" role="status">
      <p class="result-head">Solved {score.of === 'seconds' ? 'in' : 'with'} <b>{scoreText(score, outcome.value)}</b></p>
      <p class="result-marks"><Marks of={outcome.marks} /> <span>{comment}{best ? '' : ' You have done as well before.'}</span></p>
      <p class="result-ways">
        {next && <button type="button" class="link is-first" onClick={() => actions.loadScene(next.id)}>Next exercise</button>}
        <button type="button" class="link" onClick={() => actions.reset()}>Once more</button>
        <button type="button" class="link" onClick={() => actions.shareLink()}>Send as a challenge</button>
      </p>
      <IconButton icon="close" label="Close" onClick={close} />
    </div>
  );
}
