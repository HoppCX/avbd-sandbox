// The jar has to stand, to shrug off the wooden ball, and to break under the iron one: first where it is hit, and all over when it falls.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { solidProperties } from '../../src/scene/builder.ts';
import { findScene } from '../../src/scene/catalog.ts';
import type { SceneDesc, SpawnSpec } from '../../src/scene/types.ts';

/** The reference solver takes no bodies on the way. So its script runs ahead once, and what it throws waits far away until its tick. */
function withBalls(scene: SceneDesc): { body: number; tick: number; spec: SpawnSpec }[] {
  const balls: { body: number; tick: number; spec: SpawnSpec }[] = [], nothing = (): void => {};
  for (let tick = 0; tick < 300; tick++) {
    scene.update!({
      tick, time: tick / 60, input: { x: 0, y: 0, action: false }, field: nothing, setBodyVelocity: nothing, setMotorSpeed: nothing,
      spawn: (spec) => {
        const { volume, moments } = solidProperties(spec.shape), density = spec.density!;
        const body = scene.bodies.push({
          pos: [100 + 2 * balls.length, 0.2, 0], rot: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], motion: 'dynamic', gravityScale: 1,
          mass: density * volume, inertia: [density * moments[0], density * moments[1], density * moments[2]],
        }) - 1;
        scene.colliders.push({ body, shape: spec.shape, pos: [0, 0, 0], rot: [0, 0, 0, 1], frictionStatic: spec.friction!, frictionDynamic: spec.friction!, group: 1, mask: 0xffff, family: 0 });
        balls.push({ body, tick, spec });
      },
    });
  }
  return balls;
}

describe('amphora', () => {
  it('stands, bears a wooden ball and breaks under an iron one', () => {
    const scene = findScene('amphora')!.build({}), balls = withBalls(scene), world = new CpuWorld(scene), { x } = world.bodies;
    expect(balls).toHaveLength(2);
    const [wood, iron] = balls as [(typeof balls)[0], (typeof balls)[0]];
    const broken = (): number[] => scene.joints.flatMap((_, j) => (world.isJointBroken(j) ? [j] : []));
    // The lip of the jar tells whether it stands.
    const lip = scene.bodies.reduce((best, b, i) => (b.motion === 'dynamic' && b.pos[1] > scene.bodies[best]!.pos[1] ? i : best), 0), high = x[3 * lip + 1]!;
    let tick = 0, deepest = 0;
    const run = (until: number): void => {
      for (; tick < until; tick++) {
        for (const { body, tick: at, spec } of balls) if (at === tick) { spec.pos.forEach((v, k) => { x[3 * body + k] = v; }); world.setBodyVelocity(body, spec.linVel!); }
        world.step();
        deepest = Math.max(deepest, world.maxPenetration());
      }
    };
    run(wood.tick);
    expect(broken()).toEqual([]);
    expect(Math.abs(x[3 * lip + 1]! - high)).toBeLessThan(0.01);
    run(iron.tick);
    // It has arrived and is on its way back.
    expect(world.bodies.v[3 * wood.body]!).toBeLessThan(0);
    expect(broken().length).toBeLessThan(scene.joints.length * 0.02);
    expect(x[3 * lip + 1]!).toBeGreaterThan(high - 0.02);
    const welds = scene.joints.map((j) => Math.hypot(...[0, 1, 2].map((k) => x[3 * j.bodyA + k]! - iron.spec.pos[k]!)));
    run(iron.tick + 26);
    const hit = broken(), mean = (of: number[]): number => of.reduce((sum, j) => sum + welds[j]!, 0) / of.length;
    expect(hit.length).toBeGreaterThan(40);
    expect(hit.length).toBeLessThan(scene.joints.length * 0.45);
    // On the near side.
    expect(mean(hit)).toBeLessThan(mean(scene.joints.map((_, j) => j)) - 0.2);
    run(iron.tick + 210);
    expect(x[3 * lip + 1]!).toBeLessThan(high - 1);
    expect(broken().length).toBeGreaterThan(scene.joints.length * 0.4);

    // Whole chunks are left beside single sherds.
    const root = scene.bodies.map((_, i) => i), find = (i: number): number => { while (root[i] !== i) i = root[i]!; return i; };
    scene.joints.forEach((j, i) => { if (!world.isJointBroken(i)) root[find(j.bodyA)] = find(j.bodyB); });
    const sizes = new Map<number, number>();
    for (const i of new Set(scene.joints.flatMap((j) => [j.bodyA, j.bodyB]))) sizes.set(find(i), (sizes.get(find(i)) ?? 0) + 1);
    expect(sizes.size).toBeGreaterThan(12);
    expect(Math.max(...sizes.values())).toBeGreaterThan(12);

    expect(x.every(Number.isFinite)).toBe(true);
    expect(deepest).toBeLessThan(0.12);
    scene.bodies.forEach((b, i) => { if (b.motion === 'dynamic') expect(x[3 * i + 1]!).toBeGreaterThan(-0.03); });
    const moving = scene.bodies.reduce((e, b, i) => e + (b.motion === 'dynamic' ? 0.5 * b.mass * Math.hypot(...[0, 1, 2].map((k) => world.bodies.v[3 * i + k]!)) ** 2 : 0), 0);
    expect(moving).toBeLessThan(1500);
  }, 240_000);
});
