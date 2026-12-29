import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect } from 'preact/hooks';
import { EXERCISES, exerciseNumber } from '../exercises/list.ts';
import { scoreText } from '../exercises/score.ts';
import type { ExerciseState } from '../exercises/types.ts';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { Marks } from './Exercise.tsx';

/** What Euclid wrote under a task that was done, and under a truth that was shown. */
const CLOSING = { done: ['Q.E.F.', 'quod erat faciendum'], shown: ['Q.E.D.', 'quod erat demonstrandum'] } as const;

/** Pressed on the slip with an ink that was not quite even. */
function Stamp({ now }: { now: ExerciseState }): JSX.Element {
  const [letters, words] = CLOSING[now.info.shown ? 'shown' : 'done'];
  return (
    <svg class="stamp" viewBox="0 0 120 120" width="112" height="112" aria-hidden="true">
      <defs>
        <path id="stamp-ring" d="M60 60m-41.5 0a41.5 41.5 0 1 1 83 0a41.5 41.5 0 1 1 -83 0" />
        <filter id="stamp-ink" x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.55" numOctaves="2" seed={now.number} result="grain" />
          <feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -7 4.9" result="worn" />
          <feComposite in="SourceGraphic" in2="worn" operator="in" />
        </filter>
      </defs>
      <g filter="url(#stamp-ink)">
        <circle cx="60" cy="60" r="56" stroke-width="3" /><circle cx="60" cy="60" r="51.5" stroke-width="1" /><circle cx="60" cy="60" r="34" stroke-width="1" />
        <text class="stamp-ring"><textPath href="#stamp-ring" startOffset="0" textLength="252">{`${words} \u2731 ex. ${now.number} \u2731`}</textPath></text>
        <text class="stamp-letters" x="60" y="67" text-anchor="middle">{letters}</text>
      </g>
    </svg>
  );
}

/** A line drawn with one stroke of the pen. */
const Flourish = (): JSX.Element => (
  <svg class="flourish" viewBox="0 0 220 26" width="220" height="26" aria-hidden="true">
    <path pathLength="1" d="M4 14c26-13 48-11 66-1 15 8 27 10 36 2 7-7 1-14-6-11-9 4-3 19 10 18s19-14 10-18c-7-3-13 4-6 11 9 8 21 6 36-2 18-10 40-12 66 1" />
  </svg>
);

/** What came of it: a slip with a stamp, or a way back. */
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
      <Stamp now={now} />
      <p class="result-head">Solved {score.of === 'seconds' ? 'in' : 'with'} <b>{scoreText(score, outcome.value)}</b></p>
      <p class="result-marks"><Marks of={outcome.marks} /> <span>{comment}{best ? '' : ' You have done as well before.'}</span></p>
      <Flourish />
      <p class="result-ways">
        {next && <button type="button" class="link is-first" onClick={() => actions.loadScene(next.id)}>Next exercise</button>}
        <button type="button" class="link" onClick={() => actions.reset()}>Once more</button>
        <button type="button" class="link" onClick={() => actions.shareLink()}>Send as a challenge</button>
      </p>
      <IconButton icon="close" label="Close" onClick={close} />
    </div>
  );
}
