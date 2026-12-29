import { describe, expect, test } from 'vitest';
import * as quat from '../../src/math/quat.ts';
import { createRng } from '../../src/math/rng.ts';
import * as v3 from '../../src/math/vec.ts';
import type { JointDesc, Quat, Vec3 } from '../../src/scene/types.ts';
import { Bench, CNT, PLANE_BIT, checkManifold, toWorld, type ManifoldOut, type Solid } from './narrowphaseBench.ts';

// What survives from one step to the next (Sec. 3.3, 3.7), and the bookkeeping around it.

const cube = (pos: Vec3, rot?: Quat, extra: Partial<Solid> = {}): Solid => ({ shape: { type: 'box', half: [0.5, 0.5, 0.5] }, pos, rot, ...extra });
const ball = (pos: Vec3, radius = 0.5): Solid => ({ shape: { type: 'sphere', radius }, pos });
const plane: Solid = { shape: { type: 'plane' }, pos: [0, 0, 0] };
const yaw = (angle: number): Quat => quat.fromAxisAngle([0, 1, 0], angle);

function near(actual: Vec3, expected: Vec3, tolerance = 1e-4): void {
  expect(v3.distance(actual, expected), `${actual} vs ${expected}`).toBeLessThan(tolerance);
}
const only = (list: ManifoldOut[]): ManifoldOut => { expect(list).toHaveLength(1); return list[0]!; };

describe('warm start', () => {
  test('a new contact starts from nothing, ready to stick', async () => {
    const bench = await Bench.create([cube([0, 0, 0]), cube([0.1, 0.99, 0])], { pairs: [[0, 1]] });
    for (const c of only(await bench.run()).contacts) {
      expect(c.lambda).toEqual([0, 0, 0]);
      expect(c.k).toEqual([0, 0, 0]);
      expect([c.c0[1], c.c0[2]]).toEqual([0, 0]);
      expect(c.stick).toBe(true);
    }
    bench.destroy();
  });

  test('features, forces and stiffness survive many small motions of an eight-sided overlap', async () => {
    const bench = await Bench.create([cube([0, 0, 0]), cube([0.02, 0.995, 0.01], yaw(0.6))], { pairs: [[0, 1]] });
    const first = only(await bench.run());
    const label = new Map(first.contacts.map((c, i) => [c.feature, i + 1]));
    expect(label.size).toBe(4);
    await bench.solve((c) => ({ lambda: [100 * label.get(c.feature)!, 0, 0], k: [1000 * label.get(c.feature)!, 0, 0] }));
    const rng = createRng(3);
    for (let step = 0; step < 12; step++) {
      const jitter = (s: number): number => rng.range(-s, s);
      const rot = quat.mul(quat.fromRotationVector([jitter(1e-3), jitter(1e-3), jitter(1e-3)]), yaw(0.6));
      bench.move(1, [0.02 + jitter(1e-3), 0.995 + jitter(1e-3), 0.01 + jitter(1e-3)], rot);
      const m = only(await bench.run());
      checkManifold(m, bench.solids[0]!, bench.solids[1]!, 3e-3); // persistent anchors may be this far from the edges
      for (const c of m.contacts) {
        expect(label.has(c.feature)).toBe(true);
        expect(c.lambda[0]).toBeCloseTo(100 * label.get(c.feature)!, 1);
        expect(c.k[0]).toBe(1000 * label.get(c.feature)!);
      }
      await bench.solve((c) => ({ lambda: [100 * label.get(c.feature)!, 0, 0] }));
    }
    bench.destroy();
  });

  test('the force is carried as a world vector into the new basis, never as a pull', async () => {
    // A ball rolling around a corner changes its normal by a finite angle. It crosses n.y = 0, where the tangents flip.
    const bench = await Bench.create([cube([0, 0, 0]), ball([0.98, 0.02, 0])], { pairs: [[0, 1]] });
    const before = only(await bench.run());
    await bench.solve(() => ({ lambda: [50, 7, -11], k: [500, 300, 300] }));
    bench.move(1, [0.93, 0.75, 0.05]);
    const after = only(await bench.run());
    expect(v3.dot(before.n, after.n)).toBeLessThan(0.95);
    near(toWorld(after.n, after.contacts[0]!.lambda), toWorld(before.n, [50, 7, -11]), 1e-3);
    near(after.contacts[0]!.k, [500, 300, 300], 1e-2);

    // Opposite normals: the old push would now pull, so the normal part is dropped.
    await bench.solve(() => ({ lambda: [50, 0, 0] }));
    bench.move(1, [-0.98, 0, 0]);
    const flipped = only(await bench.run());
    expect(flipped.contacts[0]!.lambda[0]).toBe(0);
    bench.destroy();
  });

  test('unequal tangential stiffness turns with the basis', async () => {
    // n passes through n.y = 0 from below: tangentOf jumps, here by a quarter turn or more, while the contact barely moves.
    const angle = 1e-3;
    const at = (a: number): Vec3 => [0.7 * Math.cos(a), Math.sin(a), 0.7 * Math.cos(a)].map((x) => 0.99 * x) as Vec3;
    const bench = await Bench.create([ball([0, 0, 0]), ball(at(-angle))], { pairs: [[0, 1]] });
    const before = only(await bench.run());
    await bench.solve(() => ({ lambda: [10, 1, 2], k: [100, 400, 200] }));
    bench.move(1, at(angle));
    const after = only(await bench.run());
    const stiffnessAlong = (m: ManifoldOut, k: Vec3, d: Vec3): number => {
      const t = toWorld(m.n, [0, 1, 0]), b = toWorld(m.n, [0, 0, 1]);
      return k[1] * v3.dot(d, t) ** 2 + k[2] * v3.dot(d, b) ** 2;
    };
    const tNew = toWorld(after.n, [0, 1, 0]), bNew = toWorld(after.n, [0, 0, 1]);
    expect(Math.abs(v3.dot(tNew, toWorld(before.n, [0, 1, 0])))).toBeLessThan(0.99);
    expect(after.contacts[0]!.k[1]).toBeCloseTo(stiffnessAlong(before, [100, 400, 200], tNew), 0);
    expect(after.contacts[0]!.k[2]).toBeCloseTo(stiffnessAlong(before, [100, 400, 200], bNew), 0);
    bench.destroy();
  });

  test('when a feature changes, the nearest old contact is used', async () => {
    // B shifts so that its corner leaves A's face: the corner contact becomes an edge crossing a few millimetres away.
    const bench = await Bench.create([cube([0, 0, 0]), cube([-0.003, 0.99, 0.2])], { pairs: [[0, 1]] });
    const before = only(await bench.run());
    await bench.solve((c) => ({ lambda: [c.pA[0] > 0 ? 200 : 100, 0, 0], stick: false }));
    bench.move(1, [0.003, 0.99, 0.2]);
    const after = only(await bench.run());
    expect(new Set(after.contacts.map((c) => c.feature))).not.toEqual(new Set(before.contacts.map((c) => c.feature)));
    expect(after.contacts).toHaveLength(4);
    for (const c of after.contacts) expect(c.lambda[0]).toBeCloseTo(c.pA[0] > 0 ? 200 : 100, 1);
    bench.destroy();
  });

  test('a corner that slides far is still recognised on the body it belongs to', async () => {
    // 15 cm in one step is beyond the matching tolerance on A, but B's corners have hardly moved on B.
    const bench = await Bench.create([cube([0, 0, 0]), cube([-0.003, 0.99, 0.2])], { pairs: [[0, 1]] });
    await bench.run();
    await bench.solve((c) => ({ lambda: [c.rB[0] > 0 ? 200 : 100, 0, 0], stick: false }));
    bench.move(1, [0.15, 0.99, 0.2]);
    const left = only(await bench.run()).contacts.filter((c) => c.rB[0] < 0);
    expect(left).toHaveLength(2);
    for (const c of left) expect(c.lambda[0]).toBeCloseTo(100, 1);
    bench.destroy();
  });

  test('history does not jump to another pair or survive a step without contact', async () => {
    const bench = await Bench.create([cube([0, 0, 0]), cube([0, 0.99, 0]), cube([0, 1.98, 0])], { pairs: [[0, 1], [1, 2]] });
    await bench.run();
    await bench.solve((_, m) => ({ lambda: [m.colliderA === 0 ? 10 : 20, 0, 0] }));
    for (const m of await bench.run()) for (const c of m.contacts) expect(c.lambda[0]).toBeCloseTo(m.colliderA === 0 ? 10 : 20, 4);
    bench.move(2, [0, 3, 0]);
    expect(await bench.run()).toHaveLength(1);
    bench.move(2, [0, 1.98, 0]);
    const back = (await bench.run()).find((m) => m.colliderA === 1)!;
    for (const c of back.contacts) expect(c.lambda[0]).toBe(0);
    bench.destroy();
  });
});

describe('friction anchors', () => {
  const stack = (): Solid[] => [cube([20, 0, -7]), cube([20.1, 0.998, -7.1], yaw(0.3))];

  test('a sticking contact adds up its drift, and does not forget it', async () => {
    const bench = await Bench.create(stack(), { pairs: [[0, 1]] });
    await bench.run();
    // Each step the solver leaves the box 0.2 mm further along, well inside the friction cone.
    const step: Vec3 = [2e-4, 0, 1e-4];
    for (let i = 1; i <= 10; i++) {
      await bench.solve(() => ({ lambda: [100, 5, 5], stick: true }));
      bench.move(1, v3.addScaled(bench.solids[1]!.pos, step, 1));
      for (const c of only(await bench.run()).contacts) {
        // A - B along the tangents: B moved, so the offset is minus the drift.
        near(toWorld([0, 1, 0], [0, c.c0[1], c.c0[2]]), v3.scale(step, -i), 1e-5);
        expect(c.stick).toBe(true);
      }
    }
    // Pushed back to where it stuck, the error is gone again.
    await bench.solve(() => ({ lambda: [100, 5, 5], stick: true }));
    bench.move(1, stack()[1]!.pos);
    for (const c of only(await bench.run()).contacts) expect(Math.hypot(c.c0[1], c.c0[2])).toBeLessThan(1e-5);
    bench.destroy();
  });

  test('a twist about the normal shows up at every contact, with its own direction', async () => {
    const bench = await Bench.create(stack(), { pairs: [[0, 1]] });
    await bench.run();
    await bench.solve(() => ({ lambda: [100, 0, 0], stick: true }));
    const angle = 2e-3;
    bench.move(1, bench.solids[1]!.pos, yaw(0.3 + angle));
    for (const c of only(await bench.run()).contacts) {
      const expected = v3.scale(v3.cross([0, angle, 0], c.rB), -1);
      near(toWorld([0, 1, 0], [0, c.c0[1], c.c0[2]]), [expected[0], 0, expected[2]], 2e-5);
    }
    bench.destroy();
  });

  test('sliding, unloaded and far-displaced contacts are anchored afresh', async () => {
    const run = async (state: { lambda: Vec3; stick: boolean }, move: Vec3): Promise<ManifoldOut> => {
      const bench = await Bench.create(stack(), { pairs: [[0, 1]] });
      await bench.run();
      await bench.solve(() => state);
      bench.move(1, v3.add(bench.solids[1]!.pos, move));
      const m = only(await bench.run());
      bench.destroy();
      for (const c of m.contacts) expect([c.c0[1], c.c0[2]]).toEqual([0, 0]);
      return m;
    };
    const slid = await run({ lambda: [100, 50, 0], stick: false }, [2e-3, 0, 0]);
    for (const c of slid.contacts) { expect(c.stick).toBe(false); expect(c.lambda[0]).toBeCloseTo(100, 3); }
    const unloaded = await run({ lambda: [0, 0, 0], stick: false }, [2e-3, 0, 0]);
    for (const c of unloaded.contacts) expect(c.stick).toBe(true);
    // 6 cm is more than 5 % of the box's bounding radius of 0.87 m.
    const shoved = await run({ lambda: [100, 0, 0], stick: true }, [0.06, 0, 0]);
    for (const c of shoved.contacts) expect(c.stick).toBe(false);
  });

  test('a ball that rolls without slipping sticks without building up a false offset', async () => {
    const radius = 0.25, start: Vec3 = [0, radius - 0.002, 0];
    const bench = await Bench.create([ball(start, radius), plane]);
    await bench.run();
    let rot: Quat = [0, 0, 0, 1];
    for (let i = 1; i <= 20; i++) {
      await bench.solve(() => ({ lambda: [10, 0, 0], stick: true }));
      const angle = 0.12;   // 0.07 mm per step if the old point were carried along exactly
      rot = quat.mul(quat.fromAxisAngle([0, 0, 1], -angle), rot);
      bench.move(0, [i * angle * radius, start[1], 0], rot);
      const c = only(await bench.run()).contacts[0]!;
      expect(c.stick).toBe(true);
      near(c.rA, [0, -radius, 0], 2e-4);
      expect(Math.hypot(c.c0[1], c.c0[2])).toBeLessThan(1e-4);
    }
    bench.destroy();
  });
});

describe('bookkeeping', () => {
  test('manifold header: bodies, combined friction, mass scale', async () => {
    const solids = [cube([0, 0, 0], undefined, { motion: 'static' }), cube([0, 0.99, 0], undefined, { mass: 3, friction: [0.9, 0.4] }), cube([0, 1.98, 0], undefined, { mass: 6, friction: [0.4, 0.1] })];
    const bench = await Bench.create(solids, { pairs: [[1, 2], [0, 1]], params: { frictionScale: 0.5, dt: 0.02, substeps: 2 } });
    const list = await bench.run();
    const low = list.find((m) => m.colliderA === 0)!, high = list.find((m) => m.colliderA === 1)!;
    expect(low.massScale).toBeCloseTo(3 / 0.01 ** 2, -1);
    expect(high.massScale).toBeCloseTo(2 / 0.01 ** 2, -1);
    expect(high.friction[0]).toBeCloseTo(0.5 * 0.6, 5);
    expect(high.friction[1]).toBeCloseTo(0.5 * 0.2, 5);
    expect([high.bodyA, high.bodyB]).toEqual([1, 2]);
    expect(bench.counters[CNT.CONTACTS]).toBe(8);
    bench.destroy();
  });

  test('planes respect filters, families, exclusions and immovable bodies', async () => {
    const joint: JointDesc = {
      bodyA: 5, bodyB: 6, anchorA: [0, 0, 0], anchorB: [0, 0, 0], frameA: [0, 0, 0, 1], frameB: [0, 0, 0, 1], linear: [true, true, true],
      angular: { type: 'free' }, linearStiffness: Infinity, angularStiffness: Infinity, breakForce: Infinity, breakTorque: Infinity, collide: false,
    };
    const at = (i: number): Vec3 => [i * 3, 0.49, 0];
    const bench = await Bench.create([
      cube(at(0)), cube(at(1), undefined, { group: 2 }), cube(at(2), undefined, { mask: 2 }), cube(at(3), undefined, { family: 9 }),
      cube(at(4), undefined, { motion: 'static' }), cube(at(5)), { ...plane, mask: 1, family: 9 }, { ...plane, pos: [0, -0.01, 0] },
    ], { joints: [joint] });
    const seen = (await bench.run()).map((m) => [m.colliderA, m.colliderB - PLANE_BIT, m.bodyB]).toSorted((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
    expect(seen).toEqual([[0, 0, 6], [0, 1, 7], [1, 1, 7], [3, 1, 7], [5, 1, 7]]);
    bench.destroy();
  });

  test('a full manifold buffer drops contacts, counts them and stays intact', async () => {
    const solids: Solid[] = Array.from({ length: 200 }, (_, i) => cube([(i >> 1) * 4, (i & 1) * 0.99, 0]));
    const pairs = Array.from({ length: 100 }, (_, i): [number, number] => [2 * i, 2 * i + 1]);
    const bench = await Bench.create(solids, { pairs, manifoldCapacity: 32 });
    for (let step = 0; step < 3; step++) {
      const list = await bench.run();
      expect(list).toHaveLength(32);
      expect(bench.counters[CNT.MANIFOLDS_DROPPED]).toBe(68);
      expect(bench.counters[CNT.PREV_MANIFOLDS]).toBe(step === 0 ? 0 : 32);
      expect(bench.counters[CNT.CONTACTS]).toBe(128);
      for (const m of list) checkManifold(m, solids[m.colliderA]!, solids[m.colliderB]!, 3e-4);
    }
    bench.destroy();
  });

  test('two thousand manifolds all find themselves again through the hash', async () => {
    const n = 2000, rng = createRng(8);
    const solids: Solid[] = Array.from({ length: 2 * n }, (_, i) => ball([(i >> 1) % 50 * 3, 0.95 * (i & 1), Math.floor((i >> 1) / 50) * 3]));
    const pairs = Array.from({ length: n }, (_, i): [number, number] => [2 * i, 2 * i + 1]);
    const bench = await Bench.create(solids, { pairs });
    expect(await bench.run()).toHaveLength(n);
    await bench.solve((_, m) => ({ lambda: [m.colliderA + 1, 0, 0] }));
    bench.setPairs(pairs.toSorted(() => rng.next() - 0.5));
    const again = await bench.run();
    expect(again).toHaveLength(n);
    for (const m of again) expect(m.contacts[0]!.lambda[0]).toBeCloseTo(m.colliderA + 1, 2);
    bench.destroy();
  });

  test('many neighbours on one floor are told apart in a crowded table', async () => {
    const n = 64;
    const floor: Solid = { shape: { type: 'box', half: [50, 0.5, 50] }, pos: [0, 0, 0], motion: 'static' };
    const solids = [floor, ...Array.from({ length: n }, (_, i) => ball([(i % 8) * 2, 0.99, Math.floor(i / 8) * 2]))];
    const bench = await Bench.create(solids, { pairs: Array.from({ length: n }, (_, i): [number, number] => [0, i + 1]), manifoldCapacity: n });
    await bench.run();
    await bench.solve((_, m) => ({ lambda: [m.colliderB, 0, 0] }));
    const again = await bench.run();
    expect(again).toHaveLength(n);
    for (const m of again) expect(m.contacts[0]!.lambda[0]).toBeCloseTo(m.colliderB, 3);
    bench.destroy();
  });

  test('nothing to do is fine', async () => {
    const bench = await Bench.create([cube([0, 5, 0])]);
    expect(await bench.run()).toEqual([]);
    expect(await bench.run()).toEqual([]);
    bench.destroy();
  });
});
