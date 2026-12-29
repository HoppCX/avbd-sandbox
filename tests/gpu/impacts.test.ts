// What the world says about blows and breaks, against what mechanics says they must be.
import { describe, expect, it } from 'vitest';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { SceneDesc, SolverParams } from '../../src/scene/types.ts';
import type { Impact } from '../../src/sim/types.ts';
import type { GpuWorld } from '../../src/gpu/world.ts';
import { guardDevice, makeWorld, run, testGpu } from './worldRig.ts';

const G = 9.81;

/** Resolves when the list is there. */
async function listening(scene: SceneDesc, params: Partial<SolverParams> = {}): Promise<GpuWorld> {
  const world = await makeWorld(scene, params);
  world.watchImpacts({ picture: false, report: true });
  while (!world.render.impacts) await new Promise((r) => setTimeout(r, 5));
  return world;
}

/** Everything heard while the world runs, tick by tick. */
async function hear(world: GpuWorld, ticks: number): Promise<Impact[]> {
  const heard: Impact[] = [];
  const { queue } = (await testGpu()).device;
  for (let i = 0; i < ticks; i++) {
    await run(world, 1);
    await queue.onSubmittedWorkDone();
    await new Promise((r) => setTimeout(r, 0));
    heard.push(...world.takeImpacts());
  }
  return heard;
}

const sum = (list: readonly Impact[], of: (i: Impact) => number): number => list.reduce((s, i) => s + of(i), 0);

describe('impacts', () => {
  guardDevice();

  it('leave a world alone that has gone while their kernels were compiled', async () => {
    const b = new SceneBuilder();
    b.ground();
    b.sphere(0.2, { at: [0, 1, 0] });
    const world = await makeWorld(b.build());
    world.watchImpacts({ picture: true, report: true });
    world.destroy();
    // Another one that listens has its kernels no sooner than the first. The guard has the word on what the device says to this.
    await listening(b.build());
  });

  for (const substeps of [1, 4]) {
    it(`a falling ball gives up its momentum and its energy where it lands (${substeps} substeps)`, async () => {
      const b = new SceneBuilder();
      b.ground();
      const ball = b.sphere(0.2, { at: [1.5, 2.2, -0.7], density: 2000 });
      const scene = b.build();
      const world = await listening(scene, { substeps, gravity: [0, -G, 0] });
      const heard = await hear(world, 60);
      const { mass } = scene.bodies[ball]!, speed = Math.sqrt(2 * G * 2);
      expect(heard.length).toBeGreaterThan(0);
      expect(new Set(heard.map((i) => i.tick)).size).toBeLessThanOrEqual(3);
      expect(Math.max(...heard.map((i) => i.speed))).toBeCloseTo(speed, 0);
      expect(sum(heard, (i) => i.impulse) / (mass * speed)).toBeGreaterThan(0.85);
      expect(sum(heard, (i) => i.impulse) / (mass * speed)).toBeLessThan(1.2);
      expect(sum(heard, (i) => i.energy) / (0.5 * mass * speed * speed)).toBeGreaterThan(0.8);
      expect(sum(heard, (i) => i.energy) / (0.5 * mass * speed * speed)).toBeLessThan(1.15);
      for (const i of heard) {
        expect(i.kind).toBe('hit');
        expect(Math.hypot(i.point[0] - 1.5, i.point[1], i.point[2] + 0.7)).toBeLessThan(0.05);
        const [own, other] = i.a.body === ball ? [i.a, i.b] : [i.b, i.a];
        expect(own).toMatchObject({ body: ball, mass, size: 0.2 });
        expect(other).toMatchObject({ matter: 'floor', mass: 0, size: 0 });
        expect(Math.abs(i.normal[1])).toBeCloseTo(1, 3);
      }
    });
  }

  it('two balls in free space lose the energy of their relative motion', async () => {
    const b = new SceneBuilder();
    b.sphere(0.2, { at: [-1, 0, 0], vel: [3, 0, 0], density: 1000 });
    b.sphere(0.2, { at: [1, 0, 0], vel: [-3, 0, 0], density: 3000 });
    const scene = b.build();
    const world = await listening(scene, { gravity: [0, 0, 0] });
    const heard = await hear(world, 30);
    const [m, n] = scene.bodies.map((d) => d.mass) as [number, number];
    expect(sum(heard, (i) => i.energy) / (0.5 * ((m * n) / (m + n)) * 36)).toBeCloseTo(1, 0);
    expect(Math.abs(heard[0]!.normal[0])).toBeCloseTo(1, 3);
  });

  it('nothing is heard of what rests, slides or rolls', async () => {
    const b = new SceneBuilder();
    b.ground({ friction: 0.3 });
    for (let i = 0; i < 8; i++) b.box([0.25, 0.25, 0.25], { at: [0, 0.25 + 0.5 * i, 0] });
    b.box([0.4, 0.1, 0.3], { at: [3, 0.1, 0], vel: [4, 0, 0], friction: 0.3 });
    b.sphere(0.3, { at: [-3, 0.3, 0], vel: [-2, 0, 0], spin: [0, 0, 2 / 0.3] });
    const world = await listening(b.build());
    expect(await hear(world, 60)).toEqual([]);
  });

  it('of thousands of blows at once the strongest are kept', async () => {
    const b = new SceneBuilder();
    b.ground();
    for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) b.box([0.1, 0.1, 0.1], { at: [x * 0.3, 1, z * 0.3] });
    const heavy = b.box([0.5, 0.5, 0.5], { at: [-3, 1.4, 0], density: 5000 });
    const world = await listening(b.build());
    const heard = await hear(world, 40);
    const landing = heard.filter((i) => i.a.body === heavy || i.b.body === heavy);
    expect(landing.length).toBeGreaterThan(0);
    const most = Math.max(...heard.map((i) => heard.filter((k) => k.tick === i.tick).length));
    expect(most).toBeGreaterThan(100);
    expect(most).toBeLessThanOrEqual(192);
  });

  it('a joint that breaks and a rope that is cut are heard once each', async () => {
    const b = new SceneBuilder();
    const weight = b.box([0.2, 0.2, 0.2], { at: [0, 2, 0], density: 1000 });
    b.weld(b.anchorBody(), weight, [0, 2.2, 0], { breakForce: 0.5 * 64 * G });
    const held = b.box([0.2, 0.2, 0.2], { at: [3, 2, 0], density: 1000 });
    b.rope(b.anchorBody(), [3, 3.2, 0], held, [3, 2.2, 0]);
    const world = await listening(b.build());
    const broke = await hear(world, 10);
    expect(broke.map((i) => i.kind)).toEqual(['break']);
    expect(broke[0]!.point[1]).toBeCloseTo(2.2, 1);
    expect(broke[0]!.point[0]).toBeCloseTo(0, 1);
    expect(broke[0]!.impulse * 60).toBeCloseTo(0.5 * 64 * G, -2);
    world.cut([2, 2.8, -1], [4, 2.8, -1], [3, 2.8, 3]);
    const cut = await hear(world, 4);
    expect(cut.map((i) => i.kind)).toEqual(['tear']);
    expect(cut[0]!.point[0]).toBeCloseTo(3, 1);
    // A removed body takes its links with it without a sound.
    world.cut([2, 2.8, -1], [4, 2.8, -1], [3, 2.8, 3]);
    expect(await hear(world, 2)).toEqual([]);
  });

  it('is not looked for unless somebody wants to know', async () => {
    const b = new SceneBuilder();
    b.ground();
    b.sphere(0.2, { at: [0, 0.4, 0] });
    const world = await listening(b.build());
    world.watchImpacts({ picture: false, report: false });
    expect(world.render.impacts).toBeNull();
    expect(await hear(world, 20)).toEqual([]);
    world.watchImpacts({ picture: true, report: false });
    while (!world.render.impacts) await new Promise((r) => setTimeout(r, 5));
    expect(await hear(world, 5)).toEqual([]);
  });
});
