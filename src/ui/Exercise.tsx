import type { JSX } from 'preact';
import { exerciseNumber, exercisesFor } from '../exercises/list.ts';
import { scoreText } from '../exercises/score.ts';
import { useUi } from './context.ts';

/** What there is a limited number of, by the tool that uses it up. */
const SUPPLY: Readonly<Record<string, readonly [string, string]>> = { throw: ['ball', 'balls'], cut: ['cut', 'cuts'], link: ['rope', 'ropes'] };

/** The goal on one line, behind a mark that fills like a moon, and what has been used so far. */
export function ExerciseLine(): JSX.Element | null {
  const now = useUi().state.exercise.value;
  if (!now) return null;
  const { info, fill, say, outcome, lost, rival } = now;
  const rest = Object.entries(now.left).map(([tool, n]) => `${n} ${(SUPPLY[tool] ?? ['move', 'moves'])[n === 1 ? 0 : 1]} left`);
  const notes = [outcome ? '' : say, ...(outcome ? [] : rest), rival !== null ? `to beat: ${scoreText(info.score, rival)}` : ''].filter(Boolean);
  return (
    <div class={`goal${outcome ? ' is-solved' : lost ? ' is-lost' : ''}`}>
      <Moon fill={fill} />
      <p><span class="goal-text">{info.goal}.</span>{notes.length > 0 && <span class="goal-note">{notes.join(' · ')}</span>}</p>
    </div>
  );
}

/** A circle that fills from below. */
function Moon({ fill }: { fill: number }): JSX.Element {
  const percent = Math.round(fill * 100);
  return (
    <svg class="moon" viewBox="0 0 24 24" width="20" height="20" role="progressbar" aria-label="How far it is" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <circle cx="12" cy="12" r="9.25" class="moon-rim" />
      <circle cx="12" cy="12" r="6.75" class="moon-fill" style={{ '--fill': fill }} />
    </svg>
  );
}

/** One to three asterisks, as the old guidebooks gave them to what was worth a journey. Those that were not earned are drawn hollow. */
export function Marks({ of }: { of: number }): JSX.Element {
  return (
    <span class="marks" role="img" aria-label={`${of} of 3 marks`}>
      {[1, 2, 3].map((n) => <svg key={n} viewBox="-10 -10 20 20" width="17" height="17" class={n <= of ? 'is-earned' : ''} aria-hidden="true"><path d={ASTERISK} /></svg>)}
    </span>
  );
}
/** Six petals around a middle. */
const ASTERISK = Array.from({ length: 6 }, (_, i) => {
  const at = (r: number, a: number): string => `${(r * Math.sin(a)).toFixed(2)} ${(-r * Math.cos(a)).toFixed(2)}`, a = (i * Math.PI) / 3;
  return `M${at(1.2, a)}C${at(4.5, a - 0.5)} ${at(8.6, a - 0.42)} ${at(9, a)}C${at(8.6, a + 0.42)} ${at(4.5, a + 0.5)} ${at(1.2, a)}Z`;
}).join('');

/** Below the caption of a scene that an exercise is made of. */
export function ExerciseLinks({ scene }: { scene: string }): JSX.Element | null {
  const { state, actions } = useUi(), list = exercisesFor(scene);
  if (list.length === 0) return null;
  // One that has not been solved yet, if there is one.
  const chosen = list.find((e) => !state.results.value[e.id]) ?? list[0]!;
  return (
    <p class="caption-exercise">
      <button type="button" class="link" onPointerEnter={() => actions.prepareScene(chosen.id)} onClick={() => actions.loadScene(chosen.id)}>Exercise {exerciseNumber(chosen.id)}</button>{' '}
      {chosen.goal}.
    </p>
  );
}
