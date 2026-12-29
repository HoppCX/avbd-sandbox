// A world is saved while it runs, travels as bytes and goes on in a world of its own.
import { describe, expect, it } from 'vitest';
import { reach, restOf, solidOf } from '../../src/app/building.ts';
import { DEFAULT_TOOL_OPTIONS } from '../../src/app/state.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { defaultOptions, findScene } from '../../src/scene/catalog.ts';
import { freeze, resume, type View } from '../../src/scene/serial-freeze.ts';
import { decodeWorld, encodeWorld, inSlices } from '../../src/scene/serial.ts';
import type { SceneDesc, Vec3 } from '../../src/scene/types.ts';
import type { PickHit } from '../../src/sim/types.ts';
import type { GpuWorld } from '../../src/gpu/world.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot } from './worldRig.ts';

const DOWN: Vec3 = [0, -1, 0];
const box = (half: Vec3) => ({ type: 'box', half }) as const;
const scene = (build: (b: SceneBuilder) => void): SceneDesc => {
  const b = new SceneBuilder();
  b.ground();
  build(b);
  b.headroom(64);
  return b.build();
};
const saved = async (world: GpuWorld, origin: View['origin'] = null) => {
  const taken = (await world.snapshot())!;
  const file = await encodeWorld(await inSlices(freeze(taken, { title: 'Test', camera: world.scene.camera, still: false, origin })));
  return decodeWorld(file);
};
const above = async (world: GpuWorld, x: number, z = 0): Promise<PickHit> => (await world.pick([x, 9, z], DOWN))!;

describe('a saved world', () => {
  guardDevice();

  it('has what was built, joined and moved, and lacks what was removed or cut', async () => {
    const world = await makeWorld(scene((b) => { b.box([0.25, 0.25, 0.25], { at: [-3, 0.25, 0] }); }));
    const at = [0, 1, 2, 3].map((x) => world.spawn({ shape: box([0.2, 0.2, 0.2]), pos: [x, 0.2, 0] }));
    const shelf = world.spawn({ shape: box([0.5, 0.1, 0.5]), pos: [5, 1, 0], motion: 'static' });
    const crate = world.spawn({ shape: box([0.2, 0.2, 0.2]), pos: [5, 1.31, 0] });
    expect(world.bodyCount).toBe(6);
    const hits = await Promise.all([0, 1, 2, 3].map((x) => above(world, x)));
    world.link(hits[0]!, hits[1]!, 'weld');
    world.link(hits[1]!, hits[2]!, 'rope');
    world.link(hits[2]!, hits[3]!, 'spring');
    world.cut([1.5, 5, -5], [1.5, 5, 5], [1.5, -5, 0]);
    world.remove(1);
    world.setBodyVelocity(at[3]!, [0, 0, 2]);
    await run(world, 20);
    const before = snapshot(world), taking = saved(world);
    // The world goes on while the copy is on its way, and the copy does not notice.
    await run(world, 8);
    const then = await before, file = await taking;

    expect(file.scene.bodies.filter((b) => b.motion === 'dynamic')).toHaveLength(5);
    expect(file.scene.joints).toHaveLength(1);
    expect(file.scene.springs.map((s) => s.mode)).toEqual(['spring']);
    const again = await makeWorld(file.scene), now = await snapshot(again);
    const bodyAt = (b: number): number => file.scene.bodies.findIndex((d) => v3.distance(d.pos, then.pos(b)) < 1e-4);
    for (const b of [...at, shelf, crate]) {
      expect(bodyAt(b), `body ${b}`).toBeGreaterThan(0);
      expect(v3.distance(now.vel(bodyAt(b)), then.vel(b))).toBeLessThan(2e-3);
    }
    await run(again, 60);
    const later = await snapshot(again);
    // The weld holds, the crate rests on what cannot move, and the cut ends stay apart.
    expect(v3.distance(later.pos(bodyAt(at[0]!)), later.pos(bodyAt(at[1]!)))).toBeCloseTo(1, 2);
    expect(later.pos(bodyAt(crate))[1]).toBeCloseTo(1.3, 1);
    expect(later.pos(bodyAt(shelf))).toEqual(now.pos(bodyAt(shelf)));
    expect((await settledStats(again)).brokenJoints).toBe(0);
  });

  it('keeps the shape at rest of a soft body that is squeezed', async () => {
    const world = await makeWorld(scene((b) => {
      b.softBox({ center: [0, 0.32, 0], size: [0.6, 0.6, 0.6], cells: [3, 3, 3], density: 300, mu: 3e4, lambda: 1e5, material: b.material({ color: [1, 0, 0] }), radius: 0.02 });
    }));
    world.spawn({ shape: box([0.4, 0.05, 0.4]), pos: [0, 0.75, 0], density: 20000 });
    await run(world, 40);
    const height = (s: Awaited<ReturnType<typeof snapshot>>, n: number): number => { const y = Array.from({ length: n }, (_, i) => s.pos(i + 1)[1]); return Math.max(...y) - Math.min(...y); };
    const squeezed = height(await snapshot(world), 64), file = await saved(world);
    expect(squeezed).toBeLessThan(0.57);
    const { scene: s } = file, heavy = s.bodies.findIndex((b) => b.motion === 'dynamic' && b.inertia[0] > 0), again = await makeWorld(s);
    again.remove(heavy);
    await run(again, 90);
    expect(height(await snapshot(again), 64)).toBeGreaterThan(squeezed + 0.02);
  });

  it('has the wedges, drums and stones that were set down, and room for more', async () => {
    const world = await makeWorld(scene((b) => { b.cylinder(0.3, 0.2, { at: [-3, 0.2, 0] }); }));
    const set = (['wedge', 'pyramid', 'drum', 'coin', 'gem', 'rock'] as const).map((shape, i) => {
      const tool = { ...DEFAULT_TOOL_OPTIONS.spawn, shape, size: 0.5 + 0.1 * i }, solid = solidOf(tool), rot = restOf(tool);
      return { solid, body: world.spawn({ shape: solid, pos: [i, reach(solid, rot, DOWN), 0], rot, motion: 'static', density: 700 }) };
    });
    const tops = await Promise.all(set.map((_, i) => above(world, i))), file = await saved(world), again = await makeWorld(file.scene);
    tops.forEach((t, i) => expect(t.body).toBe(set[i]!.body));
    // The same rays meet the same faces.
    for (const [i, t] of tops.entries()) {
      const now = await above(again, i);
      expect(now.distance).toBeCloseTo(t.distance, 4);
      now.normal.forEach((x, k) => expect(x).toBeCloseTo(t.normal[k]!, 3));
      expect(again.part(now.collider)!.collider.shape.type).toBe(set[i]!.solid.type);
    }
    const [wedge] = set, more = again.spawn({ shape: wedge!.solid, pos: [0, 3, 0], motion: 'static' });
    expect((await above(again, 0)).body).toBe(more);
    // A file of a file, with what was added to it.
    expect((await saved(again)).scene.colliders.filter((c) => c.shape.type === 'hull')).toHaveLength(5);
  });

  it('goes on with its script', async () => {
    const def = findScene('demolition')!, options = { ...defaultOptions(def), floors: 2 }, start = def.build(options);
    const world = await makeWorld(start);
    await run(world, 4);
    const origin = { scene: def.id, options, tick: 4, bodies: start.bodies.map((_, i) => i), joints: start.joints.map((_, i) => i), memory: '[]' };
    const file = await saved(world, origin);
    const again = await makeWorld({ ...file.scene, update: resume(start.update!, file.origin!, 1 / 60) });
    const before = await snapshot(again);
    await run(again, 2, { x: 0, y: 0, action: true });
    const after = await snapshot(again);
    // The action throws the ball.
    const speeds = file.scene.bodies.map((_, i) => v3.distance(before.vel(i), after.vel(i)));
    expect(Math.max(...speeds)).toBeGreaterThan(4);
  });
});

describe('building', () => {
  guardDevice();

  it('hangs a hinge where the hand began, turning about the face it was on', async () => {
    const world = await makeWorld(scene(() => {}));
    world.spawn({ shape: box([0.3, 0.3, 0.3]), pos: [0, 0.3, 0], motion: 'static' });
    const wheel = world.spawn({ shape: box([0.4, 0.4, 0.05]), pos: [0, 1, 0.36], rot: quat.fromAxisAngle([0, 0, 1], 0.3) });
    const face = (await world.pick([0, 1, 5], [0, 0, -1]))!, wall = (await world.pick([0, 0.5, -5], [0, 0, 1]))!;
    expect(face.body).toBe(wheel);
    expect(world.link(face, wall, 'hinge')).toBe(0);
    world.setBodyVelocity(wheel, [0, 0, 0], [0, 0, 6]);
    await run(world, 30);
    const s = await snapshot(world), joint = (await world.snapshot())!.joints[0]!;
    expect(v3.distance(s.pos(wheel), [0, 1, 0.36])).toBeLessThan(0.02);
    expect(s.velocities[wheel * 12 + 6]).toBeGreaterThan(4);
    expect(Math.abs(quat.rotate(joint.frameA, [1, 0, 0])[2])).toBeCloseTo(1, 4);
  });

  it('puts a body elsewhere with all that hangs on it, and takes that back', async () => {
    const world = await makeWorld(scene((b) => { b.box([0.2, 0.2, 0.2], { at: [0, 0.2, 0] }); }));
    const friend = world.spawn({ shape: box([0.2, 0.2, 0.2]), pos: [0.4, 0.2, 0] }), other = world.spawn({ shape: box([0.2, 0.2, 0.2]), pos: [-1, 0.2, 0], linVel: [0, 3, 0] });
    world.link(await above(world, 0), await above(world, 0.4), 'weld');
    await run(world, 5);
    const before = await snapshot(world), mark = world.past.mark();
    await world.move(1, [3, 1, 0], quat.fromAxisAngle([0, 1, 0], Math.PI / 2));
    const after = await snapshot(world);
    expect(v3.distance(after.pos(1), [3, 1, 0])).toBeLessThan(1e-5);
    // A quarter turn about the vertical takes what was at the side to the front.
    expect(v3.distance(after.pos(friend), [3, 1, -0.4])).toBeLessThan(2e-3);
    expect(v3.length(after.vel(friend))).toBe(0);
    expect(after.pos(other)).toEqual(before.pos(other));
    expect((await above(world, 3)).body).toBe(1);
    expect(world.past.revert(mark)).toBe(true);
    expect((await snapshot(world)).pos(1)).toEqual(before.pos(1));
    await world.move(1, [3, 1, 0], [0, 0, 0, 1]);
    await run(world, 60);
    const later = await snapshot(world);
    expect(v3.distance(later.pos(1), [3, 0.2, 0])).toBeLessThan(0.02);
    expect(v3.distance(later.pos(friend), later.pos(1))).toBeCloseTo(0.4, 2);
  });

  it('knows what a part is made of, so that it can be made again', async () => {
    const world = await makeWorld(scene((b) => { b.box([0.3, 0.2, 0.1], { at: [0, 0.2, 0], density: 700, material: b.material({ color: [0.2, 0.4, 0.6] }) }); }));
    const made = world.spawn({ shape: { type: 'sphere', radius: 0.3 }, pos: [2, 0.3, 0], density: 50, motion: 'static', material: { color: [1, 0, 0] } });
    const first = await above(world, 0), second = await above(world, 2);
    expect(world.part(first.collider)).toMatchObject({ alone: true, collider: { shape: box([0.3, 0.2, 0.1]) }, material: { color: [0.2, 0.4, 0.6] } });
    expect(world.part(second.collider)).toMatchObject({ alone: true, body: { motion: 'static' }, collider: { shape: { type: 'sphere' } }, material: { color: [1, 0, 0] } });
    expect(world.part((await above(world, 5)).collider)).toBeNull();
    expect(second.rotation).toEqual([0, 0, 0, 1]);
    world.remove(made);
    expect((await above(world, 2)).body).toBe(0);
  });
});
