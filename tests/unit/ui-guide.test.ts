// The line that a first visit begins with.
import { expect, it } from 'vitest';
import { CATALOG, findDef } from '../../src/app/catalog.ts';
import { createState, presentScene, type AppState } from '../../src/app/state.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import { firstWords } from '../../src/ui/guide.ts';

const on = (id: string): AppState => {
  const state = createState();
  state.catalog.value = CATALOG;
  presentScene(state, findDef(id)!, {}, DEFAULT_PARAMS, DEFAULT_PARAMS);
  return state;
};

it('says how to take hold of things and how to look around', () => {
  expect(firstWords(on('wall'))).toMatch(/pull.*look around.*zoom/);
});

it('leaves figures, exercises and the tour to their own words, and waits for a scene', () => {
  expect(firstWords(createState())).toBeNull();
  const figure = on('lab-fig7'), exercise = on('wall'), tour = on('wall');
  figure.lab.value = { variants: [], plot: null };
  exercise.exercise.value = {} as never;
  tour.tour.value = {} as never;
  for (const state of [figure, exercise, tour]) expect(firstWords(state)).toBeNull();
});
