// Everything a person can do to a running world.
import { describe, expect, it } from 'vitest';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { JOINT, JOINT_WORDS, PARAMS, SPRING, SPRING_WORDS } from '../../src/gpu/layout.ts';
import { GpuWorld } from '../../src/gpu/world.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { SceneDesc, SpawnSpec, Vec3 } from '../../src/scene/types.ts';
import type { PickHit } from '../../src/sim/types.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot, testGpu } from './worldRig.ts';

const DOWN: Vec3 = [0, -1, 0];
const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const crate = (pos: Vec3): SpawnSpec => ({ shape: { type: 'box', half: [0.25, 0.25, 0.25] }, pos });

/** Ground, a box at the origin (body 1), a second one at x = 2 (body 2). */
function twoBoxes(headroom = 32): SceneDesc {
  const b = new SceneBuilder();
  b.ground();
  b.box([0.25, 0.25, 0.25], { at: [0, 0.25, 0] });
  b.box([0.25, 0.25, 0.25], { at: [2, 0.25, 0] });
  b.headroom(headroom);
  return b.build();
}

/** A sheet hanging from its top edge. */
function sheet(): { scene: SceneDesc; bottom: number } {
  const b = new SceneBuilder();
  const cloth = b.cloth({
    origin: [-0.5, 2, 0], u: [0.1, 0, 0], v: [0, -0.1, 0], nx: 11, ny: 11, mass: 0.3, stretch: 500, shear: 100, bend: 5, radius: 0.02,
    material: b.material({ color: [1, 1, 1] }), pin: (_i, j) => j === 0,
  });
  return { scene: b.build(), bottom: cloth.at(5, 10) };
}

describe('editing', () => {
  guardDevice();

  it('picks the nearest thing and tells dynamic from fixed', async () => {
    const world = await makeWorld(twoBoxes());
    const box = await world.pick([0.1, 5, 0.05], DOWN);
    expect(box).toMatchObject({ body: 1, dynamic: true });
    expect(box!.point[1]).toBeCloseTo(0.5, 2);
    expect(distance(box!.local, [0.1, 0.25, 0.05])).toBeLessThan(0.01);
    const ground = await world.pick([5, 5, 5], DOWN);
    expect(ground).toMatchObject({ body: 0, dynamic: false });
    expect(await world.pick([0, 5, 0], [0, 1, 0])).toBeNull();
    await run(world, 5);
    expect(await world.pick([2, 5, 0], DOWN)).toMatchObject({ body: 2 });
  });

  it('spawns bodies that fall, collide, can be picked and are recycled oldest first', async () => {
    const world = await makeWorld(twoBoxes(4));
    const first = world.spawn(crate([0, 1.5, 0]));
    expect(world.bodyCount).toBe(3);
    await run(world, 90);
    expect((await snapshot(world)).pos(first)[1]).toBeCloseTo(0.75, 1);
    expect(await world.pick([0, 5, 0], DOWN)).toMatchObject({ body: first, dynamic: true });
    const more = [1, 2, 3].map((i) => world.spawn(crate([-2 * i, 0.3, 0])));
    expect(new Set([first, ...more]).size).toBe(4);
    expect(world.spawn(crate([0, 3, 5]))).toBe(first);
    expect(world.bodyCount).toBe(6);
    await run(world, 2);
    expect((await snapshot(world)).pos(first)[2]).toBeCloseTo(5, 3);
  });

  it('removes bodies for good', async () => {
    const world = await makeWorld(twoBoxes());
    const top = world.spawn(crate([0, 0.76, 0]));
    await run(world, 20);
    world.remove(1);
    world.remove(0); // the ground stays
    expect(world.bodyCount).toBe(2);
    await run(world, 60);
    const s = await snapshot(world);
    expect(s.pos(top)[1]).toBeCloseTo(0.25, 1);
    expect(await world.pick([0, 5, 0], DOWN)).toMatchObject({ body: top });
    world.remove(top);
    expect(await world.pick([0, 5, 0], DOWN)).toMatchObject({ body: 0 });
    expect(world.spawn(crate([0, 1, 0]))).toBe(top);
  });

  it('drags a body to the cursor and lets go', async () => {
    const world = await makeWorld(twoBoxes());
    const hit = (await world.pick([0, 5, 0], DOWN))!;
    world.grab(hit.body, hit.local, [0, 2, 1]);
    await run(world, 90);
    const s = await snapshot(world);
    expect(distance(s.pos(1), [0, 1.75, 1])).toBeLessThan(0.1);
    world.releaseGrab();
    await run(world, 60);
    expect((await snapshot(world)).pos(1)[1]).toBeLessThan(0.6);
  });

  it('joins bodies to each other and to thin air', async () => {
    const world = await makeWorld(twoBoxes());
    const a = (await world.pick([0, 5, 0], DOWN))!, b = (await world.pick([2, 5, 0], DOWN))!;
    // An anchor in the air: a hit that names no body.
    const sky = { ...a, body: -1, collider: -1, point: [0, 2, 0] as Vec3, local: [0, 2, 0] as Vec3, dynamic: false };
    expect(world.link(a, sky, 'rope')).toBe(0);
    expect(world.link(a, b, 'weld')).toBe(0);
    expect(world.link(a, a, 'weld')).toBe(-1);
    const before = await snapshot(world);
    world.grab(2, [0, 0, 0], [1, 1.2, 0]);
    await run(world, 120);
    const s = await snapshot(world);
    // Welded: the distance between the two is what it was. Roped: the first box cannot leave its 1.5 m sphere.
    expect(distance(s.pos(1), s.pos(2))).toBeCloseTo(distance(before.pos(1), before.pos(2)), 1);
    expect(s.pos(1)[1]).toBeGreaterThan(0.3);
    world.remove(2);
    await run(world, 30);
    expect((await settledStats(world)).brokenJoints).toBe(1);
  });

  it('holds a ball joint at the point that was clicked', async () => {
    const world = await makeWorld(twoBoxes());
    const a = (await world.pick([0, 5, 0], DOWN))!;
    expect(world.link(a, null, 'ball')).toBe(0);
    world.setBodyVelocity(1, [0, 4, 0]);
    await run(world, 60);
    const s = await snapshot(world);
    const { poses } = s;
    expect(Number.isFinite(poses[8]!)).toBe(true);
    expect(distance(s.pos(1), [0, 0.5, 0])).toBeCloseTo(0.25, 2);
  });

  it('knows the mass that hangs on every link while links are made, cut and removed', async () => {
    const b = new SceneBuilder();
    const [top, middle, low] = [2, 3, 50].map((mass, i) => b.box([0.25, 0.25, 0.25], { at: [0, 4 - i, 0], mass }));
    b.ball(b.anchorBody(), top!, [0, 4.5, 0]);
    b.ball(top!, middle!, [0, 3.5, 0]);
    const world = await makeWorld(b.build());
    const { device } = await testGpu();
    const masses = async (): Promise<number[]> => {
      const { joints, springs } = world.render;
      const j = new Float32Array(await readBuffer(device, joints!.buffer, 0, joints!.count * JOINT_WORDS * 4));
      const s = new Float32Array(await readBuffer(device, springs!, 0, SPRING_WORDS * 4));
      return [...Array.from({ length: joints!.count }, (_, i) => j[i * JOINT_WORDS + JOINT.mass]!), s[SPRING.stiffness]!].map((m) => Math.round(m * 1000) / 1000);
    };
    const at = (body: number, y: number): PickHit => ({ body, collider: -1, point: [0, 0, 0], local: [0, y, 0], normal: [0, 1, 0], distance: 1, dynamic: true });
    await run(world, 2);
    expect(await masses()).toEqual([5, 3, 0]);
    expect(world.link(at(middle!, -0.25), at(low!, 0.25), 'rope')).toBe(0);
    expect(await masses()).toEqual([55, 53, 50]);
    await run(world, 4);
    world.cut([-5, 2.5, -5], [5, 2.5, -5], [0, 2.5, 5]);
    // Only the GPU knows what the blade hit. The answer takes the statistics of a tick and one more reading.
    for (let i = 0; i < 10 && (await masses())[0] !== 5; i++) await run(world, 4);
    expect((await settledStats(world)).brokenJoints).toBe(1);
    expect(await masses()).toEqual([5, 3, 0]);
    expect(world.link(at(middle!, -0.25), at(low!, 0.25), 'ball')).toBe(2);
    expect(await masses()).toEqual([55, 53, 50, 0]);
    world.remove(low!);
    expect((await masses()).slice(0, 2)).toEqual([5, 3]);
    await run(world, 8);
    expect((await masses()).slice(0, 2)).toEqual([5, 3]);
  });

  it('lets bodies collide again once the link between them is cut or belongs to a removed body', async () => {
    const world = await makeWorld(twoBoxes());
    const at = (body: number, y: number): PickHit => ({ body, collider: -1, point: [0, 0, 0], local: [0, y, 0], normal: [0, 1, 0], distance: 1, dynamic: body > 0 });
    // On body 1, welded; on the ground, welded at its centre; and on body 2 in a slot whose former owner was welded to body 2.
    const top = world.spawn(crate([0, 0.75, 0])), low = world.spawn(crate([4, 0.25, 0])), first = world.spawn(crate([2, 0.75, 0]));
    world.link(at(top, -0.25), at(1, 0.25), 'weld');
    world.link(at(low, -0.25), { ...at(0, 0), local: [4, 0, 0] }, 'weld');
    world.link(at(first, -0.25), at(2, 0.25), 'weld');
    await run(world, 10);
    const slab = (y: number, x: number): [Vec3, Vec3, Vec3] => [[x - 1, y, -9], [x + 1, y, -9], [x, y, 9]];
    world.cut(...slab(0.6, 0));
    world.cut(...slab(0.1, 4));
    world.remove(first);
    expect(world.spawn(crate([2, 0.75, 0]))).toBe(first);
    await run(world, 90);
    expect((await settledStats(world)).brokenJoints).toBe(3);
    const s = await snapshot(world);
    expect(s.pos(top)[1]).toBeCloseTo(0.748, 2);
    expect(s.pos(low)[1]).toBeCloseTo(0.249, 2);
    expect(s.pos(first)[1]).toBeCloseTo(0.748, 2);
  });

  it('lets bodies collide again once a joint has torn', async () => {
    const b = new SceneBuilder();
    b.ground();
    b.box([0.5, 0.25, 0.5], { at: [0, 0.25, 0], mass: 50 });
    const upper = b.box([0.25, 0.25, 0.25], { at: [0, 0.76, 0], mass: 5, vel: [0, 3, 0] });
    b.ball(1, upper, [0, 0.5, 0], { breakForce: 60 });
    const world = await makeWorld(b.build());
    await run(world, 120);
    expect((await settledStats(world)).brokenJoints).toBe(1);
    expect((await snapshot(world)).pos(upper)[1]).toBeCloseTo(0.747, 2);
  });

  it('grabs what still holds together, not what once did', async () => {
    const b = new SceneBuilder();
    const [upper, lower] = [0, 1].map((i) => b.box([0.25, 0.25, 0.25], { at: [0, 4 - i, 0], mass: i === 0 ? 2 : 200 }));
    b.ball(upper!, lower!, [0, 3.5, 0]);
    const world = await makeWorld(b.build());
    const stiffness = async (): Promise<number> => {
      world.grab(upper!, [0, 0, 0], [0, 4, 0]);
      await run(world, 1);
      return (world as unknown as { engine: { buffers: { paramWords: { f: Float32Array } } } }).engine.buffers.paramWords.f[PARAMS.grabStiffness]!;
    };
    const whole = await stiffness();
    world.cut([-5, 3.25, -5], [5, 3.25, -5], [0, 3.25, 5]);
    await expect.poll(async () => whole / await stiffness(), { timeout: 60_000 }).toBeCloseTo(202 / 2, 3);
  });

  it('cuts a cloth, and removes the piece that was hit', async () => {
    const { scene, bottom } = sheet();
    const world = await makeWorld(scene);
    await run(world, 30);
    expect((await snapshot(world)).pos(bottom)[1]).toBeGreaterThan(0.8);
    const hit = (await world.pick([0.03, 1.5, 3], [0, 0, -1]))!;
    expect(hit.dynamic).toBe(true);
    expect(hit.point[2]).toBeCloseTo(0, 1);
    world.cut([-5, 1.55, 5], [5, 1.55, 5], [0, 1.55, -10]);
    await run(world, 40);
    const s = await snapshot(world);
    expect(s.pos(bottom)[1]).toBeLessThan(0); // the lower half fell
    expect((await settledStats(world)).brokenJoints).toBeGreaterThan(10);
    expect(world.bodyCount).toBe(110);
    // The blade went between the fifth and the sixth row. The hit was below it, and only the GPU knows the pieces, so this takes a moment.
    world.remove(hit.body);
    await expect.poll(() => world.bodyCount, { timeout: 60_000 }).toBe(44);
    expect((await world.pick([0.03, 1.9, 3], [0, 0, -1]))!.dynamic).toBe(true);
    await run(world, 3);
    // What is left hangs from its pins, and goes as a whole.
    world.remove((await world.pick([0.03, 1.9, 3], [0, 0, -1]))!.body);
    await expect.poll(() => world.bodyCount, { timeout: 60_000 }).toBe(0);
  });

  it('applies fields to everything in reach', async () => {
    const world = await makeWorld(twoBoxes());
    world.field({ kind: 'blast', center: [1, 0.25, 0], radius: 3, strength: 6 });
    world.field({ kind: 'wind', center: [0, 0, 0], radius: 50, strength: 2, direction: [0, 0, 1] });
    await run(world, 1);
    const s = await snapshot(world);
    expect(s.vel(1)[0]).toBeLessThan(-3);
    expect(s.vel(2)[0]).toBeGreaterThan(3);
    expect(s.vel(1)[2]).toBeGreaterThan(0.5);
  });

  it('grows its buffers when the contacts do not fit, without losing the state', async () => {
    const b = new SceneBuilder();
    b.ground();
    for (let i = 0; i < 6 ** 3; i++) b.box([0.1, 0.1, 0.1], { at: [(i % 6) * 0.205, 0.101 + Math.floor(i / 36) * 0.202, (Math.floor(i / 6) % 6) * 0.205] });
    b.headroom(0);
    const world = await makeWorld(b.build());
    // Squeeze the buffers from outside: the plan is generous enough for every scene of the catalogue.
    const tight = await GpuWorld.create(await testGpu(), world.scene, {}, { manifolds: 100, pairs: 150 });
    const { generation } = tight.render;
    await run(tight, 80);
    for (let k = 0; k < 50 && tight.stats.overflow; k++) await run(tight, 4);
    const stats = await settledStats(tight);
    expect(stats.overflow).toBe(false);
    expect(tight.render.generation).toBeGreaterThan(generation);
    expect(tight.capacities.manifolds).toBeGreaterThan(216);
    expect(stats.maxPenetration).toBeLessThan(0.02);
    const s = await snapshot(tight);
    expect(Math.max(...world.scene.bodies.map((_, i) => s.pos(i)[1]))).toBeGreaterThan(1);
    tight.destroy();
  });

  it('keeps a field that was asked for while the buffers were being replaced', async () => {
    const b = new SceneBuilder();
    b.ground();
    for (let i = 0; i < 125; i++) b.box([0.1, 0.1, 0.1], { at: [(i % 5) * 0.202, 0.101 + Math.floor(i / 25) * 0.202, (Math.floor(i / 5) % 5) * 0.202] });
    const world = await GpuWorld.create(await testGpu(), b.build(), {}, { manifolds: 40, pairs: 60 });
    const { generation } = world.render;
    for (let i = 0; i < 2; i++) world.step(); // the second is measured, and the measurement starts the growth
    world.field({ kind: 'wind', center: [0.4, 0.5, 0.4], radius: 50, strength: 3, direction: [0, 0, 1] });
    await expect.poll(() => world.render.generation, { timeout: 30_000 }).toBeGreaterThan(generation);
    await run(world, 1);
    expect((await snapshot(world)).vel(125)[2]).toBeGreaterThan(2);
    world.destroy();
  });

  it('survives destruction with work in flight', async () => {
    const world = await makeWorld(twoBoxes());
    for (let i = 0; i < 10; i++) world.step();
    const pending = world.pick([0, 5, 0], DOWN);
    world.destroy();
    world.step();
    await pending;
  });
});
