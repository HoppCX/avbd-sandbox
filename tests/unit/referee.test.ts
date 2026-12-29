import { beforeAll, describe, expect, it, vi } from 'vitest';
import { FIRST_SCENE, findDef } from '../../src/app/catalog.ts';
import { Progress } from '../../src/app/progress.ts';
import { Referee, permitted, rivalHash, rivalInHash } from '../../src/app/referee.ts';
import { createState, pinnedParams, usableTools } from '../../src/app/state.ts';
import { EXERCISES, fetchExercises, setupOf } from '../../src/exercises/list.ts';
import { lasting, marksFor, scoreText } from '../../src/exercises/score.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import type { SimWorld } from '../../src/sim/types.ts';
import { figureLabel } from '../../src/ui/format.ts';
import { CATALOG } from '../../src/app/catalog.ts';

beforeAll(fetchExercises);

const store = (text: string | null = null) => {
  let kept = text;
  return { getItem: () => kept, setItem: vi.fn((_key: string, value: string) => void (kept = value)) };
};

/** The first exercise, with a world whose bodies are where the test puts them. */
const setup = (kept: string | null = null) => {
  const box = store(kept), progress = new Progress(box), state = createState('day', progress.results), referee = new Referee(state, progress);
  const def = findDef('ex-ball')!, scene = def.build({}), { watch } = setupOf(scene)!;
  referee.begin(def, scene, null, false);
  const watched = new Map(watch.map((i) => [i, scene.bodies[i]!.pos] as const));
  const at = (tick: number): void => referee.look({ scene, watched, stats: { tick }, params: DEFAULT_PARAMS } as unknown as SimWorld, -1);
  const drop = (n: number): void => watch.slice(0, n).forEach((i) => watched.set(i, [3, 0.1, 0]));
  return { box, state, referee, def, scene, at, drop, watch };
};

describe('the referee', () => {
  it('hands out the tools of the exercise, and takes them back at the end', () => {
    const { state, referee } = setup();
    expect(state.tool.value).toBe('throw');
    expect(usableTools(state)).toEqual(['throw']);
    expect(pinnedParams(state)).toContain('gravity');
    const { mass } = state.toolOptions.value.throw;
    referee.end();
    expect(state.toolOptions.value.throw.mass).not.toBe(mass);
    expect(usableTools(state)).toBeNull();
    expect(state.exercise.value).toBeNull();
  });

  it('counts strokes, runs out of them, and gives them back with time', () => {
    const { state, referee } = setup(), marks = [10, 20, 30].map((tick) => ({ tick }));
    for (const mark of marks) referee.acted('throw', mark);
    expect(referee.left('throw')).toBe(0);
    expect(usableTools(state)).toEqual([]);
    referee.undone(marks[2]!);
    referee.returned(30, false);
    expect(referee.left('throw')).toBe(1);
    referee.returned(20, false); // the second one was thrown after the end of tick 20
    expect(referee.left('throw')).toBe(2);
    referee.returned(10, true);
    expect(referee.left('throw')).toBe(2);
  });

  it('takes back only the last of several strokes made while time stood still', () => {
    const { referee } = setup(), marks = [0, 0, 0].map((tick) => ({ tick }));
    for (const mark of marks) referee.acted('throw', mark);
    referee.undone(marks[2]!);
    referee.returned(0, false);
    expect(referee.left('throw')).toBe(1);
  });

  it('sees how far it is, and writes down what has been solved', () => {
    const { state, referee, at, drop, watch, box } = setup();
    at(2);
    expect(state.exercise.value).toMatchObject({ fill: 0, outcome: null });
    referee.acted('throw', { tick: 2 });
    drop(3);
    at(4);
    expect(state.exercise.value!.fill).toBeCloseTo(3 / watch.length);
    drop(watch.length);
    at(6);
    expect(state.exercise.value).toMatchObject({ fill: 1, outcome: { value: 1, marks: 3 }, best: true });
    expect(JSON.parse(box.setItem.mock.lastCall![1])).toEqual({ 'ex-ball': { value: 1, marks: 3 } });
    expect(referee.result).toBe(1);
  });

  it('has not seen yet what came later when time goes back', () => {
    const { state, referee, scene, at, drop, watch } = setup();
    at(2);
    const before = structuredClone(scene.memory!);
    referee.acted('throw', { tick: 3 });
    drop(watch.length);
    at(6);
    expect(state.exercise.value!.outcome).not.toBeNull();
    before.forEach((kept, i) => Object.assign(scene.memory![i]!, structuredClone(kept))); // as GpuWorld.goBack does
    referee.returned(2, false);
    expect(state.exercise.value).toMatchObject({ fill: 0, outcome: null, touched: false });
    expect(referee.left('throw')).toBe(3);
  });

  it('keeps the solver of an exercise as it is, also against a link', () => {
    expect(permitted(findDef('ex-ball')!, { gravity: [0, 0, 0], iterations: 3 })).toEqual({});
    expect(permitted(findDef(FIRST_SCENE)!, { iterations: 3 })).toEqual({ iterations: 3 });
  });
});

it('remembers only better results, and survives a store full of nonsense', () => {
  const progress = new Progress(store('{"ex-ball":{"value":"x"},"ex-blocks":{"value":20,"marks":3},"y":7}'));
  expect(progress.results.value).toEqual({ 'ex-blocks': { value: 20, marks: 3 } });
  expect(progress.add('ex-blocks', { value: 25, marks: 3 })).toBe(false);
  expect(progress.add('ex-ball', { value: 2, marks: 2 })).toBe(true);
  expect(progress.results.value['ex-blocks']!.value).toBe(20);
  expect(new Progress(store('nonsense')).results.value).toEqual({});
  expect(new Progress(null).add('ex-ball', { value: 1, marks: 3 })).toBe(true);
});

it('passes a result on in the address', () => {
  expect(rivalInHash(`#scene=ex-ball${rivalHash(12.3456)}`)).toBe(12.3);
  for (const hash of ['', '#scene=ex-ball', '#beat=', '#beat=x', '#beat=-1', '#beat=Infinity']) expect(rivalInHash(hash)).toBeNull();
});

it('gives marks by what is printed', () => {
  const score = { of: 'seconds', unit: ['second', 'seconds'], three: 30, two: 60 } as const;
  expect([30.04, 30.06, 60, 61].map((v) => marksFor(score, v))).toEqual([3, 2, 2, 1]);
  expect(scoreText(score, 1)).toBe('1.0 seconds');
  expect(scoreText({ ...score, of: 'moves', unit: ['ball', 'balls'] }, 1)).toBe('1 ball');
});

it('measures how long something lasts without a break', () => {
  const notes = {};
  expect([true, true, false, true].map((so) => lasting(notes, 'x', so, 0.5))).toEqual([0.5, 1, 0, 0.5]);
});

it('numbers exercises apart from the plates', () => {
  expect(EXERCISES.map((e) => figureLabel(findDef(e.id)!, CATALOG))).toEqual(EXERCISES.map((_, i) => `Exercise ${i + 1}`));
  expect(new Set(EXERCISES.map((e) => e.id)).size).toBe(EXERCISES.length);
});
