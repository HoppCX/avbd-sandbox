// Every exercise can be solved with the tools it offers, and not by the first trick that comes to mind. Played with the real tools, camera and referee
// on the reference solver; tools/exercises.mjs performs the same plays in a browser.
import { beforeAll, describe, expect, it } from 'vitest';
import { EXERCISES, EXERCISE_PLATES, fetchExercises, setupOf } from '../../src/exercises/list.ts';
import { validateScene } from '../../src/scene/builder.ts';
import { SCENES } from '../../src/scene/catalog.ts';
import { watchedBodies } from '../../src/scene/shots.ts';
import { deepestOverlap } from '../unit/scenes-overlap.ts';
import { Trial, perform } from './cpu-hand.ts';
import { PLAYS } from './plays.ts';

beforeAll(fetchExercises);

describe.each(EXERCISES.map((e) => [e.id, e] as const))('%s', (id, info) => {
  it('is a sound scene and a goal in a few words', () => {
    const scene = EXERCISE_PLATES.find((d) => d.id === id)!.build({}), setup = setupOf(scene)!;
    expect(() => validateScene(scene)).not.toThrow();
    expect(deepestOverlap(scene).depth).toBeLessThan(0.0021);
    expect(watchedBodies(scene).length).toBeLessThanOrEqual(32);
    for (const body of [...setup.watch, ...(setup.fixed ?? [])]) expect(scene.bodies[body]).toBeDefined();
    expect(info.goal.length).toBeLessThanOrEqual(64);
    expect(info.goal).not.toMatch(/[.!]$/);
    expect(info.score.three).toBeLessThanOrEqual(info.score.two);
    for (const fit of info.fits) expect(SCENES.some((s) => s.id === fit), fit).toBe(true);
    expect(Object.keys(info.tools).length + (info.params?.length ?? 0) + (info.keys?.length ?? 0)).toBeGreaterThan(0);
  });

  it('does not solve itself, and does not fall apart', async () => {
    const trial = await Trial.open(id);
    trial.app.playing.value = true;
    await trial.wait(8);
    expect(await trial.state()).not.toBe('solved');
    if (!info.still) expect(await trial.state()).toBe('open');
  });

  it('has a play that solves it with three marks', () => expect(PLAYS.some((p) => p.exercise === id && p.ends === 'solved' && p.marks === 3)).toBe(true));

  it.each(PLAYS.filter((p) => p.exercise === id).map((p) => [p.name, p] as const))('%s', async (_name, play) => {
    const trial = await perform(play);
    expect(await trial.state(), trial.exercise.lost ?? trial.exercise.say).toBe(play.ends);
    if (play.marks) expect(trial.exercise.outcome!.marks).toBeGreaterThanOrEqual(play.marks);
  });
});
