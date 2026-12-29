// The beach animals have to walk: level, upright, where they are told to, and without coming apart at the hinges.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { findScene } from '../../src/scene/catalog.ts';
import type { Vec3 } from '../../src/scene/types.ts';
import { REACH, legAt } from '../../src/scene/scenes/walker-leg.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';

describe('the leg', () => {
  const turn = Array.from({ length: 360 }, (_, i) => legAt((i * Math.PI) / 180, -1));

  it('closes at every angle of the crank with rods of constant length', () => {
    const length = (p: readonly number[], q: readonly number[]): number => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!);
    for (const l of turn) {
      expect(length(l.crank, l.knee)).toBeCloseTo(50, 9);
      expect(length(l.crank, l.ankle)).toBeCloseTo(61.9, 9);
      expect(length(l.hip, l.heel)).toBeCloseTo(39.4, 9);
      expect(length(l.heel, l.foot)).toBeCloseTo(65.7, 9);
      expect(length(l.pivot, l.ankle)).toBeCloseTo(39.3, 9);
    }
  });

  it('keeps a foot on level ground for a third of the turn and lifts it well clear of the rest', () => {
    const heights = turn.map((l) => l.foot[1]);
    expect(Math.min(...heights)).toBeCloseTo(-REACH, 1);
    expect(heights.filter((y) => y < -REACH + 0.5).length).toBeGreaterThanOrEqual(120);
    expect(Math.max(...heights)).toBeGreaterThan(-REACH + 20);
  });
});

describe('the animal', () => {
  /** Walks the grown animal alone, and reports on its frame. */
  function walk(seconds: number, input: { x: number; y: number }): { path: Vec3[]; upright: number; heading: Vec3; jointError: number } {
    const scene = findScene('walker')!.build({ herd: 1 });
    const world = new CpuWorld(scene);
    const body = scene.follow!;
    const built = scene.bodies[body]!.rot;
    const direction = (v: Vec3): Vec3 => quat.rotate([...world.bodies.q.subarray(4 * body, 4 * body + 4)] as typeof built, quat.rotateInv(built, v));
    const path: Vec3[] = [];
    let upright = 1;
    let jointError = 0;
    const nothing = (): void => {};
    for (let tick = 0; tick < seconds * 60; tick++) {
      scene.update!({
        tick, time: tick / 60, input: { ...input, action: false }, field: nothing, spawn: nothing, setWind: nothing,
        setBodyVelocity: nothing, setMotorSpeed: (joint, speed) => world.setMotorSpeed(joint, speed),
      });
      world.step();
      path.push([...world.bodies.x.subarray(3 * body, 3 * body + 3)] as Vec3);
      upright = Math.min(upright, direction([0, 1, 0])[1]);
      jointError = Math.max(jointError, world.jointError().max);
    }
    return { path, upright, heading: direction([0, 0, -1]), jointError };
  }

  it('strolls to the right by itself, level and in one piece', () => {
    const { path, upright, heading, jointError } = walk(7, { x: 0, y: 0 });
    expect(v3.distance(path[0]!, path.at(-1)!)).toBeGreaterThan(5);
    expect(heading[0]).toBeGreaterThan(0.3);
    // It may climb over a plank or a crate on the way.
    expect(upright).toBeGreaterThan(0.96);
    const heights = path.map((p) => p[1]);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(0.2);
    expect(jointError).toBeLessThan(0.0035);
  });

  it('walks faster when told to, and turns left', () => {
    const { path, upright, heading } = walk(5, { x: -0.7, y: 1 });
    const length = path.reduce((sum, p, i) => sum + (i > 0 ? v3.distance(p, path[i - 1]!) : 0), 0);
    expect(length).toBeGreaterThan(5.5);
    expect(heading[0]).toBeLessThan(-0.2);
    expect(upright).toBeGreaterThan(0.96);
  });
});
