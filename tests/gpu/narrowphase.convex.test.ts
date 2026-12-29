// The kernels for cylinders and hulls against the reference in double precision, src/cpu/convex.ts, which has tests of its own.
import { expect, test } from 'vitest';
import { ContactSet, SOLID_BOX, SOLID_CAPSULE, SOLID_CYLINDER, SOLID_HULL, SOLID_PLANE, SOLID_SPHERE, collide, type Solid as Placed } from '../../src/cpu/collide.ts';
import { hullOf, hullReach, placedHull } from '../../src/math/hull.ts';
import * as mat3 from '../../src/math/mat3.ts';
import * as quat from '../../src/math/quat.ts';
import { createRng, type Rng } from '../../src/math/rng.ts';
import * as v3 from '../../src/math/vec.ts';
import type { Quat, Shape, Vec3 } from '../../src/scene/types.ts';
import { Bench, colliderPose, touch, type ManifoldOut, type Solid } from './narrowphaseBench.ts';

const EACH = 120;
const MARGIN = 0.02; // per pair
const turn = (rng: Rng): Quat => quat.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
const direction = (rng: Rng): Vec3 => v3.normalize([rng.gauss(), rng.gauss(), rng.gauss()]);

/** Sizes of about half a metre. */
const shapes: Record<string, (rng: Rng) => Shape> = {
  drum: (rng) => ({ type: 'cylinder', radius: rng.range(0.2, 0.5), halfLength: rng.range(0.2, 0.5) }),
  coin: (rng) => ({ type: 'cylinder', radius: rng.range(0.3, 0.5), halfLength: rng.range(0.02, 0.05) }),
  rubble: (rng) => placedHull(Array.from({ length: 6 + rng.int(26) }, () => v3.scale(direction(rng), rng.range(0.4, 0.5)))).shape,
  wedge: () => placedHull([[-0.5, 0, -0.3], [0.5, 0, -0.3], [-0.5, 0.4, -0.3], [-0.5, 0, 0.3], [0.5, 0, 0.3], [-0.5, 0.4, 0.3]]).shape,
  box: (rng) => ({ type: 'box', half: [rng.range(0.1, 0.5), rng.range(0.1, 0.5), rng.range(0.1, 0.5)] }),
  ball: (rng) => ({ type: 'sphere', radius: rng.range(0.1, 0.5) }),
  capsule: (rng) => ({ type: 'capsule', radius: rng.range(0.05, 0.2), halfLength: rng.range(0.1, 0.4) }),
  plane: () => ({ type: 'plane' }),
};
const KIND = { box: SOLID_BOX, sphere: SOLID_SPHERE, capsule: SOLID_CAPSULE, plane: SOLID_PLANE, cylinder: SOLID_CYLINDER, hull: SOLID_HULL } as const;

function placed(s: Solid): Placed {
  const { pos, rot } = colliderPose(s), { shape } = s;
  return {
    kind: KIND[shape.type], p: Float64Array.from(pos), R: Float64Array.from(mat3.fromQuat(rot)), radius: 'radius' in shape ? shape.radius : 0,
    half: Float64Array.from(shape.type === 'box' ? shape.half : shape.type === 'hull' ? hullReach(shape.points) : [0, 'halfLength' in shape ? shape.halfLength : 0, 0]),
    ...(shape.type === 'hull' ? { hull: hullOf(shape.points) } : {}),
  };
}

const set = new ContactSet();
/** Depths, deepest first, and the normal of the reference. */
function reference(a: Solid, b: Solid, margin = MARGIN): { n: Vec3; depths: number[] } {
  const count = collide(placed(a), placed(b), margin, set);
  return { n: [set.n[0]!, set.n[1]!, set.n[2]!], depths: [...set.depth.subarray(0, count)].sort((x, y) => y - x) };
}
const depthsOf = (m: ManifoldOut): number[] => m.contacts.map((c) => c.depth).sort((x, y) => y - x);

const NEW = ['drum', 'coin', 'rubble', 'wedge'];
const names = Object.keys(shapes);
const kinds = names.flatMap((a, i) => names.slice(i).map((b) => [a, b] as const)).filter(([a, b]) => NEW.includes(a) && b !== 'plane');

test('every pair of kinds agrees with the reference', async () => {
  const rng = createRng(21), solids: Solid[] = [], label: string[] = [];
  for (const [one, other] of kinds) {
    for (let k = 0; k < EACH; k++) {
      // Either may come first.
      const [f, g] = k & 1 ? [other, one] : [one, other], at: Vec3 = [rng.range(-20, 20), rng.range(0, 20), rng.range(-20, 20)];
      const put = (shape: Shape, centre: Vec3): Solid => {
        const rot = turn(rng), localPos: Vec3 = [rng.range(-0.3, 0.3), rng.range(-0.3, 0.3), rng.range(-0.3, 0.3)];
        return { shape, rot, localPos, localRot: turn(rng), pos: v3.sub(centre, quat.rotate(rot, localPos)) };
      };
      const a = put(shapes[f]!(rng), at), shape = shapes[g]!(rng), d = direction(rng), b = put(shape, v3.addScaled(at, d, 1.2));
      // Together until they overlap by a centimetre or two.
      for (let i = 0; i < 40 && Math.max(-1, ...reference(a, b).depths) < 0.01 + 0.01 * (k % 3); i++) b.pos = v3.addScaled(b.pos, d, -0.03);
      solids.push(a, b);
      label.push(`${f}/${g}`);
    }
  }
  const pairs = label.map((_, i): [number, number] => [2 * i, 2 * i + 1]), bench = await Bench.create(solids, { pairs, margin: MARGIN / 2, params: { contactSlop: 0.002 } });
  const found = new Map((await bench.run()).map((m) => [m.colliderA / 2, m]));
  const odd = new Map<string, string[]>();
  let touching = 0;
  label.forEach((name, i) => {
    const want = reference(solids[2 * i]!, solids[2 * i + 1]!), m = found.get(i);
    const complain = (what: string): void => { odd.set(name, [...(odd.get(name) ?? []), `${i} ${what}`]); };
    if (want.depths.length === 0 || want.depths[0]! < 1e-3) return;
    touching++;
    if (!m) { complain('missing'); return; }
    const got = depthsOf(m);
    expect(got.every(Number.isFinite) && m.n.every(Number.isFinite)).toBe(true);
    // Where two directions are equally good either may win.
    if (Math.abs(got[0]! - want.depths[0]!) > 2.5e-3) complain(`depth ${got[0]} instead of ${want.depths[0]}`);
    else if (v3.dot(m.n, want.n) > 0.9999 && got.length !== want.depths.length) complain(`${got.length} contacts instead of ${want.depths.length}`);
    expect(new Set(m.contacts.map((c) => c.feature)).size).toBe(m.contacts.length);
    for (const c of m.contacts) expect(v3.length(v3.sub(v3.sub(c.pA, c.pB), v3.scale(m.n, c.depth)))).toBeLessThan(1e-4);
  });
  bench.destroy();
  expect(touching).toBeGreaterThan(0.9 * label.length);
  const list = [...odd].flatMap(([name, what]) => what.map((w) => `${name} ${w}`));
  console.log(`${list.length} of ${touching} pairs differ`);
  expect(list.length, list.slice(0, 30).join('\n')).toBeLessThan(0.01 * touching);
}, 60_000);

test('a cylinder that comes down beside a face is not lost', async () => {
  const wheel = quat.mul([0.22640569765289792, 0.021102913301839978, 0.009003271141652145, -0.9737628398276603], quat.fromAxisAngle([0, 0, 1], -Math.PI / 2));
  const block: Solid = { shape: { type: 'box', half: [0.239, 0.0307, 0.1635] }, pos: [0, 0, 0], rot: [0, 0.9178357643755355, 0, 0.39696033760714244] };
  for (const y of [0.35, 0.34, 0.335, 0.33, 0.32]) {
    const a: Solid = { shape: { type: 'cylinder', radius: 0.3, halfLength: 0.11 }, pos: [-0.1609, y, 0.1858], rot: wheel };
    const m = await touch(a, block, { margin: MARGIN }), want = reference(a, block, 2 * MARGIN);
    expect(want.depths.length).toBeGreaterThan(0);
    expect(m, `height ${y}`).toBeDefined();
    expect(depthsOf(m!)[0]!).toBeCloseTo(want.depths[0]!, 4);
    expect(v3.dot(m!.n, want.n)).toBeGreaterThan(0.9999);
  }
}, 60_000);

test('on planes everything lies as it should', async () => {
  const rng = createRng(5), solids: Solid[] = NEW.flatMap((name) => Array.from({ length: 60 }, (_, k): Solid => {
    const shape = shapes[name]!(rng), rot = k % 4 === 0 ? quat.fromAxisAngle([1, 0, 0], (Math.PI / 2) * (k % 8 === 0 ? 1 : 2)) : turn(rng);
    return { shape, rot, pos: [3 * k, 0.4, 0] };
  }));
  const ground: Solid = { shape: { type: 'plane' }, pos: [0, 0, 0], rot: quat.fromAxisAngle([0, 0, 1], 0.001) };
  for (const s of solids) for (let i = 0; i < 100 && Math.max(-1, ...reference(s, ground).depths) < 0.004; i++) s.pos = v3.add(s.pos, [0, -0.004, 0]);
  const bench = await Bench.create([...solids, ground], { margin: MARGIN / 2 }), found = new Map((await bench.run()).map((m) => [m.colliderA, m]));
  solids.forEach((s, i) => {
    const want = reference(s, ground), m = found.get(i);
    expect(m, `solid ${i}`).toBeDefined();
    const got = depthsOf(m!);
    expect(got.length, `${s.shape.type} ${i}: ${got} instead of ${want.depths}`).toBe(want.depths.length);
    got.forEach((d, k) => expect(Math.abs(d - want.depths[k]!)).toBeLessThan(1e-4));
  });
  bench.destroy();
});

test('contacts at rest keep their names while the shapes creep', async () => {
  const drum: Shape = { type: 'cylinder', radius: 0.3, halfLength: 0.1 }, stone = placedHull([[-0.3, 0, -0.2], [0.3, 0, -0.2], [-0.3, 0, 0.2], [0.3, 0, 0.2], [-0.2, 0.2, -0.1], [0.2, 0.2, 0.1], [-0.2, 0.2, 0.1], [0.2, 0.2, -0.1]]).shape;
  const low = Math.min(...stone.points.map((p) => p[1]));
  for (const [shape, y] of [[drum, 0.099], [stone, -low - 0.001]] as const) {
    for (const under of [{ type: 'box', half: [1, 0.5, 1] }, { type: 'cylinder', radius: 0.8, halfLength: 0.5 }] as Shape[]) {
      const bench = await Bench.create([{ shape: under, pos: [0, -0.5, 0], motion: 'static' }, { shape, pos: [0, y, 0] }], { pairs: [[0, 1]] });
      let last: number[] | null = null;
      for (let step = 0; step < 12; step++) {
        bench.move(1, [0.001 * step, y + 2e-5 * Math.sin(7 * step), 0], quat.fromRotationVector([1e-4 * Math.sin(3 * step), 2e-3 * step, 1e-4 * Math.cos(5 * step)]));
        const [m] = await bench.run(), names = m!.contacts.map((c) => c.feature).sort((p, q) => p - q);
        expect(names.length).toBe(4);
        if (last) expect(names).toEqual(last);
        last = names;
      }
      bench.destroy();
    }
  }
});

test('coins meet in every special position without a number that is none', async () => {
  const coin: Shape = { type: 'cylinder', radius: 0.012, halfLength: 0.001 };
  for (const [pos, rot] of [[[0, 0.002, 0], [0, 0, 0, 1]], [[0, 0, 0], [0, 0, 0, 1]], [[0, 0.0129, 0], quat.fromAxisAngle([1, 0, 0], Math.PI / 2)], [[0.0239, 0, 0], [0, 0, 0, 1]]] as [Vec3, Quat][]) {
    const m = await touch({ shape: coin, pos: [0, 0, 0] }, { shape: coin, pos, rot }, { margin: 1e-3 });
    expect(m, String(pos)).toBeDefined();
    for (const c of m!.contacts) expect(Number.isFinite(c.depth) && c.rA.every(Number.isFinite)).toBe(true);
  }
});
