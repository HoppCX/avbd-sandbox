// The chain reaction from the push to the finale. The cues of its shots are the milestones: each is a body that has to be set moving by the
// stage before it.
import { expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import * as v3 from '../../src/math/vec.ts';
import { contraption } from '../../src/scene/scenes/contraption.ts';

const BALLS = 60;

it('every stage sets off the next, and the stone breaks the crate', () => {
  const scene = contraption.build({ count: BALLS });
  const world = new CpuWorld(scene);
  const cues = scene.shots!.map((s) => s.cue);
  const times: number[] = [];
  const latest = 45;
  /** The balls are the last bodies of the scene. */
  const fallen = (): number => Array.from({ length: BALLS }, (_, i) => world.bodies.position(scene.bodies.length - 1 - i)).filter((p) => p[1] < 2).length;
  while ((times.length < cues.length || fallen() < BALLS / 2) && world.time < latest) {
    scene.update!({
      tick: world.tick, time: world.time, input: { x: 0, y: 0, action: false }, field: () => {}, spawn: () => {}, setWind: () => {},
      setBodyVelocity: (body, lin, ang) => world.setBodyVelocity(body, lin, ang), setMotorSpeed: (joint, speed) => world.setMotorSpeed(joint, speed),
    });
    world.step();
    cues.forEach(({ body, moved }, i) => {
      if (times[i] === undefined && v3.distance(world.bodies.position(body), scene.bodies[body]!.pos) > moved) times[i] = world.time;
    });
  }
  expect(times, `cues after ${times.map((t) => t.toFixed(1)).join(', ')} s`).toHaveLength(cues.length);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  // Half a minute from the push to the finale: long enough to follow, short enough to wait for.
  expect(times.at(-1)! - times[0]!).toBeGreaterThan(20);
  expect(fallen()).toBeGreaterThanOrEqual(BALLS / 2);
}, 600_000);
