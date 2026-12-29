// Hulls that come and go while a world runs: whoever is there has its own record, wherever that lies by now.
import { describe, expect, it } from 'vitest';
import { hullBase } from '../../src/gpu/buffers.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { BF, BODY, BODY_WORDS, COLLIDER, COLLIDER_WORDS, SHAPE, Words } from '../../src/gpu/layout.ts';
import { VISUAL_WORDS, packVisual } from '../../src/gpu/render-data.ts';
import { GpuWorld } from '../../src/gpu/world.ts';
import { hullOf, hullRecordSize, packHull, placedHull } from '../../src/math/hull.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { SceneDesc, SpawnSpec, Vec3 } from '../../src/scene/types.ts';
import { random } from './rng.ts';
import { guardDevice, makeWorld, run, snapshot, testGpu, wentBack } from './worldRig.ts';

const CORNERS: Vec3[] = [[-0.5, 0, -0.5], [0.5, 0, -0.5], [-0.5, 0.6, -0.5], [-0.5, 0, 0.5], [0.5, 0, 0.5], [-0.5, 0.6, 0.5]];
const wedge = placedHull(CORNERS).shape, record = hullRecordSize(hullOf(wedge.points));
const sized = (size: number): SpawnSpec['shape'] => ({ type: 'hull', points: wedge.points.map((p) => v3.scale(p, size)) });
const scene = (headroom: number): SceneDesc => {
  const b = new SceneBuilder();
  b.ground();
  b.hull(CORNERS, { at: [0, 0, -9], motion: 'static' });
  b.headroom(headroom);
  return b.build();
};

/** Compares the record of everybody who is alive with what it should be, for the solver and for the renderer. Returns the sizes that are there. */
async function check(world: GpuWorld): Promise<number[]> {
  const { device } = await testGpu(), { bvh, visuals, hulls, visualCount, bodies } = world.render;
  const [c, v, h, b] = (await Promise.all([bvh!.colliders!, visuals, hulls!, bodies!].map((x) => readBuffer(device, x)))).map((x) => new Float32Array(x)) as [Float32Array, Float32Array, Float32Array, Float32Array];
  const words = new Uint32Array(c.buffer), flags = new Uint32Array(b.buffer), found: number[] = [];
  for (let i = 0; i < bvh!.colliderCount; i++) {
    const { shape, body } = world.part(i)!.collider;
    if (shape.type !== 'hull' || flags[body * BODY_WORDS + BODY.flags]! & BF.DEAD) continue;
    const hull = hullOf(shape.points), size = 4 * hullRecordSize(hull), want = new Float32Array(size), at = i * COLLIDER_WORDS;
    packHull(want, 0, hull);
    expect(words[at + COLLIDER.shape]).toBe(SHAPE.HULL);
    const place = words[at + COLLIDER.hull]!;
    expect(place).toBeGreaterThanOrEqual(hullBase(world.capacities));
    expect(c.slice(4 * place, 4 * place + size)).toEqual(want);
    // The renderer has the same table and is told the same place.
    const drawn = place - hullBase(world.capacities), seen = new Words(VISUAL_WORDS), first = (visualCount - bvh!.colliderCount + i) * VISUAL_WORDS;
    packVisual(seen, 0, { body, shape, pos: [0, 0, 0], rot: [0, 0, 0, 1], material: 0 }, drawn);
    expect(v.slice(first + 8, first + 12)).toEqual(seen.f.slice(8, 12));
    expect(h.slice(4 * drawn, 4 * drawn + size)).toEqual(want);
    found.push(Math.round(1e6 * v3.length(shape.points[0]!)));
  }
  return found;
}

async function alive(world: GpuWorld, collider: number): Promise<boolean> {
  const { body } = world.part(collider)!.collider, flags = await readBuffer((await testGpu()).device, world.render.bodies!, (body * BODY_WORDS + BODY.flags) * 4, 4);
  return (new Uint32Array(flags)[0]! & BF.DEAD) === 0;
}

describe('hulls made at run time', () => {
  guardDevice();

  it('have records of their own, hundreds of sizes in little room, also in the past and after it', async () => {
    const world = await GpuWorld.create(await testGpu(), scene(64), {}, { hulls: 21 * record }), r = random(3);
    try {
      const next = (): void => { world.spawn({ shape: sized(0.2 + r()), pos: [6 * r() - 3, 0.5 + 3 * r(), 6 * r() - 3] }); };
      const states = new Map<number, number[]>();
      for (let t = 1; t <= 40; t++) {
        for (let k = 0; k < 8; k++) next();
        if (t % 3 === 0) world.remove(2 + Math.floor(20 * r()));
        await run(world, 1);
        if (t % 8 === 0) states.set(t, await check(world));
        // Nobody was put into the slot of another who is still there.
        if (t % 8 === 0) expect(states.get(t)).toHaveLength(world.bodyCount + 1);
        // The room of the scene's own hull and twenty more; the oldest had to go.
        expect(world.bodyCount).toBeLessThanOrEqual(20);
      }
      expect(states.get(40)!.length).toBe(21);
      for (const t of [24, 8, 32, 16, 40]) {
        world.past.show(t - 0.5);
        expect(await check(world), `tick ${t}`).toEqual(states.get(t));
      }
      world.past.show(23.5);
      expect(world.past.resume()).toBe(24);
      const mark = world.past.mark();
      wentBack(world, 24);
      for (let k = 0; k < 60; k++) next();
      await run(world, 3);
      expect(await check(world)).not.toEqual(states.get(24));
      expect(world.past.revert(mark)).toBe(true);
      expect(await check(world)).toEqual(states.get(24));
    } finally { world.destroy(); }
  }, 300_000);

  it('lie on the ground by their own corners after others have made room for them', async () => {
    const world = await GpuWorld.create(await testGpu(), scene(64), {}, { hulls: 21 * record }), { rot } = placedHull(CORNERS);
    try {
      const low = Math.min(...wedge.points.map((p) => quat.rotate(rot, p)[1])), sizes = new Map<number, number>();
      for (let i = 0; i < 70; i++) {
        const size = 0.3 + (i * 37 % 70) / 100;
        sizes.set(world.spawn({ shape: sized(size), rot, pos: [2 * (i % 10), 0.02 - low * size, 2 * Math.floor(i / 10)] }), size);
        if (i % 5 === 0) await run(world, 1);
      }
      expect(world.bodyCount).toBe(20);
      await run(world, 40);
      const now = await snapshot(world);
      let there = 0;
      for (let i = 0; i < world.render.bvh!.colliderCount; i++) {
        const { solid, live } = { solid: world.part(i)!.collider, live: await alive(world, i) };
        if (!live || !sizes.has(solid.body)) continue;
        there++;
        expect(now.pos(solid.body)[1], `body ${solid.body}`).toBeCloseTo(-low * sizes.get(solid.body)!, 2);
        expect(Math.hypot(...now.vel(solid.body))).toBeLessThan(0.05);
      }
      expect(there).toBe(20);
    } finally { world.destroy(); }
  }, 300_000);

  it('are the shape that is hit, and stay so when the buffers grow', async () => {
    const world = await makeWorld(scene(400)), sizes = Array.from({ length: 300 }, (_, i) => 0.5 + i / 400);
    sizes.forEach((s, i) => world.spawn({ shape: sized(s), pos: [2 * (i % 20), 1, 2 * Math.floor(i / 20)] }));
    const top = async (i: number): Promise<number> => (await world.pick([2 * (i % 20), 9, 2 * Math.floor(i / 20)], [0, -1, 0]))!.distance;
    const before = await Promise.all([0, 57, 142, 299].map(top));
    // The distance from the middle to the surface above it grows with the size.
    before.forEach((d, k) => expect((8 - d) / sizes[[0, 57, 142, 299][k]!]!).toBeCloseTo((8 - before[0]!) / sizes[0]!, 4));
    expect(8 - before[0]!).toBeGreaterThan(0.01);
    const old = world.render.generation;
    await (world as unknown as { grow(pairs: number, manifolds: number): Promise<void> }).grow(1000, 1000);
    expect(world.render.generation).toBe(old + 1);
    expect(await Promise.all([0, 57, 142, 299].map(top))).toEqual(before);
    expect(await check(world)).toHaveLength(301);
  }, 300_000);
});
