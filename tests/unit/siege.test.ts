// The castle has to stand without stirring until it is hit, and then to break where it is hit and nowhere else.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { findScene } from '../../src/scene/catalog.ts';

describe('siege', () => {
  it('stands still, and loses the top of one tower to the first shot', () => {
    const scene = findScene('siege')!.build({ count: 600 });
    const world = new CpuWorld(scene);
    const { x } = world.bodies;
    // The masonry: whatever is heavy and belongs neither to the engine nor to the bridge.
    const stones = scene.bodies.flatMap((b, i) => (b.motion === 'dynamic' && b.mass > 40 && b.pos[2] < 8 && !(Math.abs(b.pos[0]) < 1 && b.pos[2] > 0.3) ? [i] : []));
    expect(stones.length).toBeGreaterThan(300);
    const moved = (from: Float64Array, i: number): number => Math.hypot(x[3 * i]! - from[3 * i]!, x[3 * i + 1]! - from[3 * i + 1]!, x[3 * i + 2]! - from[3 * i + 2]!);
    const farthest = (from: Float64Array): number => Math.max(...stones.map((i) => moved(from, i)));

    // The crew of the engine aims at the tower on the left and looses by itself after a second and a half. Its stone needs another one to arrive.
    let tick = 0;
    const nothing = (): void => {};
    const run = (until: number): void => {
      for (; tick < until; tick++) {
        scene.update!({
          tick, time: tick / 60, input: { x: 0, y: 0, action: false }, field: nothing, spawn: nothing, setWind: nothing,
          setBodyVelocity: (b, v, w) => world.setBodyVelocity(b, v, w), setMotorSpeed: (j, s) => world.setMotorSpeed(j, s),
        });
        world.step();
      }
    };
    const built = Float64Array.from(x);
    run(75);
    // The first load presses the stones together a little.
    expect(farthest(built)).toBeLessThan(0.012);
    const settled = Float64Array.from(x);
    run(145);
    expect(farthest(settled)).toBeLessThan(0.0015);
    expect(scene.joints.some((_, j) => world.isJointBroken(j))).toBe(false);

    run(200);
    const thrown = stones.filter((i) => moved(settled, i) > 0.3);
    expect(thrown.length).toBeGreaterThan(5);
    expect(thrown.length).toBeLessThan(stones.length / 3);
    expect(Math.max(...stones.filter((i) => scene.bodies[i]!.pos[0] > 1.4).map((i) => moved(settled, i)))).toBeLessThan(0.05);
  }, 240_000);
});
