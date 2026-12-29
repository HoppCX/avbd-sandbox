// The exercises in the order in which they are printed, from very easy to devilish. New ones go to the end or between; ids stay.
import type { SceneDef, SceneDesc } from '../scene/types.ts';
import { DOMINOES } from './info/dominoes.ts';
import { GLASS } from './info/glass.ts';
import { ONE_BALL } from './info/one-ball.ts';
import { ROVER } from './info/rover.ts';
import { SLAB } from './info/slab.ts';
import { RIGHT_THREAD } from './info/thread.ts';
import { THREE_BLOCKS } from './info/three-blocks.ts';
import type { ExerciseInfo, ExerciseWork, Setup } from './types.ts';

export const EXERCISES: readonly ExerciseInfo[] = [ONE_BALL, RIGHT_THREAD, DOMINOES, THREE_BLOCKS, SLAB, ROVER, GLASS];

export const findExercise = (id: string | undefined): ExerciseInfo | undefined => EXERCISES.find((e) => e.id === id);
export const exerciseNumber = (id: string): number => EXERCISES.findIndex((e) => e.id === id) + 1;
export const exercisesFor = (scene: string): readonly ExerciseInfo[] => EXERCISES.filter((e) => e.fits.includes(scene));

let works: Readonly<Record<string, ExerciseWork>> | null = null;
let coming: Promise<void> | null = null;

/** Fetches the scenes and the judges. Before that no exercise can be built. */
export function fetchExercises(): Promise<void> {
  return (coming ??= import('./works.ts').then((m) => void (works = m.WORKS), (e: unknown) => {
    coming = null;
    throw e;
  }));
}
export const exercisesHere = (): boolean => works !== null;

const setups = new WeakMap<SceneDesc, Setup>();
/** The judge that belongs to a scene that build() has made. */
export const setupOf = (scene: SceneDesc): Setup | undefined => setups.get(scene);

/** The exercises as entries of the catalogue. */
export const EXERCISE_PLATES: readonly SceneDef[] = EXERCISES.map((e) => ({
  id: e.id, title: e.title, category: 'exercises', caption: `${e.goal}. ${e.text}`, hint: e.hint, ...(e.keys && { keys: e.keys }), ...(e.still && { still: true }),
  late: { here: exercisesHere, fetch: fetchExercises },
  build: () => {
    const work = works?.[e.id];
    if (!work) throw new Error(`The exercise ${e.id} has not been fetched.`);
    const setup = work.build();
    setup.scene.watch = [...setup.watch];
    setups.set(setup.scene, setup);
    return setup.scene;
  },
}));
