import { describe, expect, it, vi } from 'vitest';
import { clothBending, SceneBuilder, validateScene } from '../../src/scene/builder.ts';
import { defaultOptions, findScene } from '../../src/scene/catalog.ts';
import { freeze, recall, resume, type View } from '../../src/scene/serial-freeze.ts';
import { readWorld, writeWorld, type Origin, type SavedWorld } from '../../src/scene/serial.ts';
import type { SceneDesc, SceneRuntime, Vec3 } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import type { Snapshot } from '../../src/sim/types.ts';
import { FIXTURES } from '../fixtures.ts';

const run = <T>(job: Generator<void, T>): T => {
  for (;;) {
    const step = job.next();
    if (step.done) return step.value;
  }
};

/** What a world would report right after it was made from this scene. */
function snapshotOf(scene: SceneDesc): Snapshot & { removed: Set<number>; joints: (SceneDesc['joints'][number] | null)[]; springs: (SceneDesc['springs'][number] | null)[] } {
  return {
    ...scene, removed: new Set(), joints: [...scene.joints], springs: [...scene.springs], params: { ...DEFAULT_PARAMS, ...scene.params },
    poses: Float32Array.from(scene.bodies.flatMap((b) => [...b.pos, 0, ...b.rot])),
    velocities: Float32Array.from(scene.bodies.flatMap((b) => [...b.linVel, 0, ...b.angVel, 0, 0, 0, 0, 0])),
  };
}
const build = (id: string): SceneDesc => { const def = findScene(id)!; return def.build(defaultOptions(def)); };
const view = (scene: SceneDesc, origin: Origin | null = null): View => ({ title: 'x', camera: scene.camera, still: false, origin });
const itself = (scene: SceneDesc): Origin => ({ scene: 's', options: {}, tick: 0, bodies: scene.bodies.map((_, i) => i), joints: scene.joints.map((_, i) => i), memory: '[]' });
const kept = (world: SavedWorld): SavedWorld => run(readWorld(run(writeWorld(world))));

describe('a world that is saved while it runs', () => {
  it('is where the bodies are now, and as fast', () => {
    const scene = FIXTURES['a stack']!(), s = snapshotOf(scene);
    s.poses.set([1, 2, 3, 0, 0, 0, 0.6, 0.8], 8);
    s.velocities.set([4, 0, 0, 0, 0, 5, 0], 12);
    const { bodies } = kept(run(freeze(s, view(scene)))).scene;
    expect(bodies[1]!.pos).toEqual([1, 2, 3]);
    expect(bodies[1]!.rot[2]).toBeCloseTo(0.6, 4);
    expect([bodies[1]!.linVel, bodies[1]!.angVel]).toEqual([[4, 0, 0], [0, 5, 0]]);
  });

  it('leaves out what was removed, broken or lost, and joins up the rest', () => {
    const b = new SceneBuilder();
    b.ground();
    const boxes = [0, 1, 2, 3].map((x) => b.box([0.2, 0.2, 0.2], { at: [x, 1, 0] }));
    for (let i = 1; i < 4; i++) b.ball(boxes[i - 1]!, boxes[i]!, [i - 0.5, 1, 0]);
    b.rope(boxes[0]!, [0, 1, 0], boxes[3]!, [3, 1, 0]);
    b.spring(boxes[2]!, [2, 1, 0], boxes[3]!, [3, 1, 0], { stiffness: 10 });
    b.ball(b.anchorBody(), boxes[0]!, [0, 2, 0]);
    const scene = b.build(), s = snapshotOf(scene);
    s.removed.add(boxes[1]!);
    s.springs[1] = null;
    s.joints[3] = null;
    s.poses[boxes[2]! * 8 + 1] = NaN;
    const { scene: left, origin } = run(freeze(s, view(scene, itself(scene))));
    validateScene(left);
    // The ground and two boxes. The nail in the air has nothing to hold any more.
    expect(left.bodies.map((x) => x.pos[0])).toEqual([0, 0, 3]);
    expect(left.colliders.map((c) => c.body)).toEqual([0, 1, 2]);
    expect(left.joints).toEqual([]);
    expect(left.springs.map((x) => [x.mode, x.bodyA, x.bodyB])).toEqual([['rope', 1, 2]]);
    expect(Array.from(origin!.bodies)).toEqual([0, boxes[0], boxes[3]]);
  });

  it('keeps the hole in a torn cloth', () => {
    const scene = build('curtain'), s = snapshotOf(scene), surface = scene.surfaces[0]!;
    const torn = surface.tearSprings!.find((x) => x !== 0xffffffff)!;
    s.springs[torn] = null;
    const now = kept(run(freeze(s, view(scene)))).scene, after = now.surfaces[0]!;
    validateScene(now);
    const hit = Array.from({ length: surface.triangles.length / 3 }, (_, t) => t).filter((t) => surface.tearSprings!.subarray(3 * t, 3 * t + 3).includes(torn));
    expect(hit.length).toBeGreaterThan(0);
    expect(after.triangles.length).toBe(surface.triangles.length - 3 * hit.length);
    // Every edge that can tear still belongs to a spring between corners of its triangle.
    after.tearSprings!.forEach((spring, i) => {
      if (spring === 0xffffffff) return;
      const t = 3 * Math.floor(i / 3), corners = after.triangles.subarray(t, t + 3), { bodyA, bodyB } = now.springs[spring]!;
      expect(corners.includes(bodyA) && corners.includes(bodyB)).toBe(true);
    });
  });

  it('keeps the bend elements that still lie on something, under the new numbers of their bodies and springs', () => {
    const b = new SceneBuilder();
    const [gone] = [b.box([0.2, 0.2, 0.2], { at: [9, 1, 0] })];
    const cloth = b.cloth({
      origin: [0, 1, 0], u: [0.1, 0, 0], v: [0, 0.1, 0], nx: 6, ny: 4, mass: 0.1, radius: 0.02, stretch: 200, shear: 80, ...clothBending(1e-3, 0.1), material: b.material({ color: [1, 1, 1] }), air: true,
    });
    const scene = b.build(), s = snapshotOf(scene), where = (body: number): Vec3 => scene.bodies[body]!.pos;
    // A vertical cut between the second and the third column.
    scene.springs.forEach((k, i) => { if ((where(k.bodyA)[0] < 0.15) !== (where(k.bodyB)[0] < 0.15)) s.springs[i] = null; });
    s.removed.add(gone!);
    s.removed.add(cloth.at(5, 3));
    const { scene: now } = kept(run(freeze(s, view(scene))));
    validateScene(now);
    expect(now.surfaces[0]!.air).toBe(true);
    const crosses = (bodies: readonly number[], at: (body: number) => Vec3): boolean => new Set(bodies.map((v) => at(v)[0] < 0.15)).size > 1;
    expect(now.bends!.some((e) => crosses(e.bodies, (v) => now.bodies[v]!.pos))).toBe(false);
    expect(now.bends).toHaveLength(scene.bends!.filter((e) => !crosses(e.bodies, where) && !e.bodies.includes(cloth.at(5, 3))).length);
    for (const e of now.bends!) for (const k of e.springs) expect(e.bodies).toEqual(expect.arrayContaining([now.springs[k]!.bodyA, now.springs[k]!.bodyB]));
  });

  it('remembers the shape of a soft body that is squeezed at the moment', () => {
    const scene = FIXTURES['soft blocks']!(), s = snapshotOf(scene);
    for (let i = 0; i < scene.bodies.length; i++) s.poses[8 * i + 1]! *= 0.5;
    const twice = kept(run(freeze(snapshotOf(kept(run(freeze(s, view(scene)))).scene), view(scene)))).scene;
    const before = scene.tets[7]!, after = twice.tets[7]!;
    before.bodies.forEach((b, k) => after.rest![k]!.forEach((x, axis) => expect(x).toBeCloseTo(scene.bodies[b]!.pos[axis]!, 5)));
  });
});

describe('the script of a saved world', () => {
  it('finds its bodies and joints under their new numbers, and its place in time', () => {
    const watched = new Map<number, Vec3>([[2, [7, 0, 0]], [1, [8, 0, 0]]]);
    const rt = { watched, time: 1, tick: 60, input: { x: 0, y: 0, action: false }, setBodyVelocity: vi.fn(), setMotorSpeed: vi.fn(), spawn: vi.fn(), field: vi.fn(), setWind: vi.fn() };
    const seen: number[] = [];
    const script = (r: SceneRuntime): void => {
      seen.push(r.tick, r.time);
      expect([...r.watched!]).toEqual([[6, [7, 0, 0]]]);
      r.setBodyVelocity(5, [1, 0, 0]);
      r.setBodyVelocity(6, [2, 0, 0]);
      r.setMotorSpeed(1, 9);
      r.setMotorSpeed(0, 8);
    };
    resume(script, { scene: 's', options: {}, tick: 30, bodies: [0, -1, 6], joints: [1], memory: '[]' }, 0.5)(rt);
    expect(seen).toEqual([90, 16]);
    expect(rt.setBodyVelocity.mock.calls).toEqual([[2, [2, 0, 0], undefined]]);
    expect(rt.setMotorSpeed.mock.calls).toEqual([[0, 9]]);
  });

  it('goes on winding its ropes and knows what its magnet holds', () => {
    const b = new SceneBuilder();
    const [gone, crane, magnet, load] = [0, 1, 2, 3].map((x) => b.box([0.2, 0.2, 0.2], { at: [2 * x, 1, 0] }));
    b.spring(gone!, [0, 1, 0], crane!, [2, 1, 0], { stiffness: 9 });
    const rope = b.rope(crane!, [2, 1, 0], magnet!, [4, 1, 0]);
    b.weld(gone!, crane!, [1, 1, 0]);
    const scene = b.build(), s = snapshotOf(scene);
    s.removed.add(gone!);
    s.joints[0] = s.springs[0] = null;
    // Made by the magnet while the world ran.
    s.joints[1] = { ...scene.joints[0]!, bodyA: magnet!, bodyB: load! };
    const memory = JSON.stringify([{ hold: { body: load, joint: 1 }, other: { body: gone, joint: 0 }, speed: 2 }]);
    const world = kept(run(freeze(s, view(scene, { ...itself(scene), springs: [0, 1], memory }))));
    expect(JSON.parse(world.origin!.memory)).toEqual([{ hold: { body: 2, joint: 0 }, other: { body: -1, joint: -1 }, speed: 2 }]);
    const hold = { body: 2, joint: 0 };
    const rt = { time: 0, tick: 0, input: { x: 0, y: 0, action: false }, setBodyVelocity: vi.fn(), setMotorSpeed: vi.fn(), setReelSpeed: vi.fn(), grip: vi.fn(), release: vi.fn(), spawn: vi.fn(), field: vi.fn() };
    resume((r) => {
      r.setReelSpeed!(rope, 0.5);
      r.grip!(hold, magnet!, { at: [0, 0, 0], direction: [0, -1, 0], reach: 1, strength: 1 });
      r.release!(hold);
    }, world.origin!, 1 / 60)(rt);
    expect(rt.setReelSpeed.mock.calls).toEqual([[0, 0.5]]);
    expect(rt.grip.mock.calls[0]!.slice(0, 2)).toEqual([hold, 1]);
    expect(rt.release).toHaveBeenCalledWith(hold);
  });

  it('gets its notes back, but only what fits them', () => {
    const fresh = () => [{ phase: 'ready', shots: 0, manned: false, speeds: [0, 0] }, [{ joint: 3, speed: 0 }]];
    const notes = fresh(), later = [{ phase: 'wind', shots: 3, manned: true, speeds: [1, 2] }, [{ joint: 3, speed: 9 }]];
    recall(notes, JSON.stringify(later));
    expect(notes).toEqual(later);
    const strange = fresh();
    recall(strange, '[{"phase":7,"shots":1e999,"manned":null,"speeds":[5,"x",6],"more":1,"__proto__":{"a":1}},[{"joint":{},"speed":4},{"joint":1}]]');
    expect(strange).toEqual([{ phase: 'ready', shots: 0, manned: false, speeds: [5, 0] }, [{ joint: 3, speed: 4 }]]);
    for (const damaged of ['', '[', 'null', '7', '{}', '[[[[]]]]']) {
      recall(strange, damaged);
      expect(strange).toHaveLength(2);
    }
  });

  it('is left out when it does not get along with them', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const script = vi.fn(() => { throw new Error('lost'); }), rt = { time: 0, tick: 0, input: { x: 0, y: 0, action: false }, setBodyVelocity: vi.fn(), setMotorSpeed: vi.fn(), spawn: vi.fn(), field: vi.fn(), setWind: vi.fn() };
    const update = resume(script, { scene: 's', options: {}, tick: 0, bodies: [], joints: [], memory: '' }, 1 / 60);
    update(rt);
    update(rt);
    expect(script).toHaveBeenCalledTimes(1);
  });
});
