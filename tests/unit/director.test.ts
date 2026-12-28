import { describe, expect, it } from 'vitest';
import { OrbitCamera } from '../../src/app/camera.ts';
import { Director } from '../../src/app/director.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { watchedBodies } from '../../src/scene/shots.ts';
import type { CameraDesc, SceneDesc, Vec3 } from '../../src/scene/types.ts';

const whole: CameraDesc = { target: [0, 1, 0], distance: 10, yaw: 0, pitch: 0.3 };
const close: CameraDesc = { target: [0, 0.5, 0], distance: 2, yaw: 1, pitch: 0.1 };
const end: CameraDesc = { target: [5, 1, 0], distance: 4, yaw: -1, pitch: 0.2 };

/** Two balls: the view travels with the first once it moves, and rests at the end once the second does. */
function story(): SceneDesc {
  const b = new SceneBuilder();
  const [first, second] = [b.sphere(0.1, { at: [0, 1, 0] }), b.sphere(0.1, { at: [5, 1, 0] })];
  b.camera(whole);
  b.shot({ cue: { body: first, moved: 0.2 }, camera: close, follow: first });
  b.shot({ cue: { body: second, moved: 0.2 }, camera: end });
  return b.build();
}
const at = (first: Vec3, second: Vec3 = [5, 1, 0]): Map<number, Vec3> => new Map([[0, first], [1, second]]);

function settle(director: Director, positions: Map<number, Vec3>, tick = 0, dt = 1 / 60): CameraDesc {
  let view = director.update(positions, tick, dt);
  for (let t = 0; t < 8; t += dt) view = director.update(positions, tick, dt);
  return view;
}

describe('director', () => {
  it('watches every body a shot refers to once', () => expect(watchedBodies(story())).toEqual([0, 1]));

  it('shows the whole until the first cue', () => {
    for (const positions of [new Map<number, Vec3>(), at([0.1, 1, 0])]) {
      const view = settle(new Director(story()), positions);
      expect(view.target).toEqual(whole.target);
      expect(view.distance).toBeCloseTo(whole.distance);
    }
  });

  it('travels with a body, goes on to the next shot, and back when the scene is rewound', () => {
    const director = new Director(story());
    const following = settle(director, at([2, 1, 0]), 10);
    expect(following.target).toEqual([2, 1.5, 0]);
    expect(following.distance).toBeCloseTo(close.distance);
    expect(settle(director, at([2, 1, 0], [5, 0.5, 0]), 20).target).toEqual(end.target);
    // The second body comes back to where it was, which is no reason to turn back.
    expect(settle(director, at([2, 1, 0]), 30).target).toEqual(end.target);
    expect(settle(director, at([0, 1, 0]), 5).target).toEqual(whole.target);
  });

  it('takes the same way at any frame rate and never overshoots', () => {
    const [slow, fast] = [new Director(story()), new Director(story())];
    const cue = at([5, 1, 0], [5, 0.5, 0]);
    let before = 0;
    for (let i = 0; i < 60; i++) {
      const view = slow.update(cue, i, 1 / 30);
      fast.update(cue, i, 1 / 60);
      expect(fast.update(cue, i, 1 / 60).target[0]).toBeCloseTo(view.target[0], 9);
      expect(view.target[0]).toBeGreaterThanOrEqual(before);
      expect(view.target[0]).toBeLessThanOrEqual(5);
      before = view.target[0];
    }
  });
});

describe('a camera that is led', () => {
  it('stays where somebody takes it, and goes to the action when asked back', () => {
    const camera = new OrbitCamera();
    camera.frame(whole);
    camera.lead(close);
    expect(camera.describe()).toEqual(close);
    camera.orbit(200, 0);
    const taken = camera.describe();
    camera.lead(end);
    expect(camera.describe()).toEqual(taken);
    expect(camera.strayed).toBe(true);
    camera.reset();
    expect(camera.describe().target).toEqual(end.target);
    camera.lead(close);
    expect(camera.describe()).toEqual(close);
  });
});
