import { describe, expect, test } from 'vitest';
import * as mat3 from '../../src/math/mat3.ts';
import * as quat from '../../src/math/quat.ts';
import { createRng, type Rng } from '../../src/math/rng.ts';
import * as v3 from '../../src/math/vec.ts';
import type { Quat, Shape, Vec3 } from '../../src/scene/types.ts';
import { Bench, CNT, checkManifold, colliderPose, type ManifoldOut, type Solid } from './narrowphaseBench.ts';

// Thousands of random pairs against references written independently of the shader, in double precision.

const PAIRS = 3000;
const MARGIN = 0.04; // per pair

const randomQuat = (rng: Rng): Quat => quat.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
const randomDirection = (rng: Rng): Vec3 => v3.normalize([rng.gauss(), rng.gauss(), rng.gauss()]);

/** Pairs of random shapes in random poses, each pair at its own place, at distances that make most of them touch. */
async function runRandom(seed: number, shapeA: (rng: Rng) => Shape, shapeB: (rng: Rng) => Shape, reach: (rng: Rng) => number): Promise<{ solids: Solid[]; found: Map<number, ManifoldOut> }> {
  const rng = createRng(seed);
  const solids: Solid[] = [];
  for (let i = 0; i < PAIRS; i++) {
    const at: Vec3 = [rng.range(-50, 50), rng.range(0, 30), rng.range(-50, 50)];
    const offset = v3.scale(randomDirection(rng), reach(rng));
    // Colliders sit off centre and turned in their bodies, so a mix-up of the frames cannot go unnoticed.
    const place = (shape: Shape, centre: Vec3): Solid => {
      const rot = randomQuat(rng), localPos: Vec3 = [rng.range(-0.3, 0.3), rng.range(-0.3, 0.3), rng.range(-0.3, 0.3)];
      return { shape, rot, localPos, localRot: randomQuat(rng), pos: v3.sub(centre, quat.rotate(rot, localPos)) };
    };
    solids.push(place(shapeA(rng), at), place(shapeB(rng), v3.add(at, offset)));
  }
  const bench = await Bench.create(solids, {
    pairs: Array.from({ length: PAIRS }, (_, i): [number, number] => [2 * i, 2 * i + 1]), margin: MARGIN / 2, params: { contactSlop: 0 },
  });
  const list = await bench.run();
  expect(bench.counters[CNT.CONTACTS]).toBe(list.reduce((n, m) => n + m.contacts.length, 0));
  const found = new Map(list.map((m) => [m.colliderA / 2, m]));
  expect(found.size).toBe(list.length);
  bench.destroy();
  return { solids, found };
}

/** Half width of a box along a direction, and its axes. */
function boxOf(s: Solid): { centre: Vec3; axes: Vec3[]; half: Vec3 } {
  if (s.shape.type !== 'box') throw new Error('not a box');
  const { pos, rot } = colliderPose(s);
  const m = mat3.fromQuat(rot);
  return { centre: pos, axes: [mat3.column(m, 0), mat3.column(m, 1), mat3.column(m, 2)], half: s.shape.half };
}
type Box = ReturnType<typeof boxOf>;
const extent = (b: Box, n: Vec3): number => b.axes.reduce((sum, a, i) => sum + b.half[i]! * Math.abs(v3.dot(a, n)), 0);
/** Overlap of the two projections when B may only leave along +n. */
const overlap = (a: Box, b: Box, n: Vec3): number => extent(a, n) + extent(b, n) - v3.dot(v3.sub(b.centre, a.centre), n);
/** Least overlap over the 15 axes, negative when separated, and the direction in which B leaves. */
function leastOverlap(a: Box, b: Box): { depth: number; axis: Vec3 } {
  const axes = [...a.axes, ...b.axes];
  for (const x of a.axes) for (const y of b.axes) { const c = v3.cross(x, y); if (v3.length(c) > 1e-6) axes.push(v3.normalize(c)); }
  let best = { depth: Infinity, axis: axes[0]! };
  for (const n of axes) for (const axis of [n, v3.neg(n)]) { const depth = overlap(a, b, axis); if (depth < best.depth) best = { depth, axis }; }
  return best;
}

test('box and box agree with a 15-axis reference', async () => {
  const size = (rng: Rng): Shape => ({ type: 'box', half: [rng.range(0.1, 0.6), rng.range(0.1, 0.6), rng.range(0.1, 0.6)] });
  const { solids, found } = await runRandom(11, size, size, (rng) => rng.range(0.1, 1.3));
  let touching = 0, exact = 0, edges = 0;
  for (let i = 0; i < PAIRS; i++) {
    const sA = solids[2 * i]!, sB = solids[2 * i + 1]!, a = boxOf(sA), b = boxOf(sB), m = found.get(i);
    const { depth } = leastOverlap(a, b);
    if (depth < -MARGIN - 1e-4) { expect(m, `pair ${i} is ${-depth} apart`).toBeUndefined(); continue; }
    if (depth < 1e-3) { if (m) checkManifold(m, sA, sB); continue; }
    touching++;
    expect(m, `pair ${i} overlaps by ${depth}`).toBeDefined();
    checkManifold(m!, sA, sB);
    if (m!.contacts[0]!.feature >> 9 >= 6) edges++;
    // The axis preference may give up this much, no more.
    const slack = 0.01 * Math.min(0.2, ...a.half, ...b.half);
    const deepest = Math.max(...m!.contacts.map((c) => c.depth));
    expect(deepest).toBeGreaterThan(depth - slack - 1e-4);
    expect(deepest).toBeLessThan(depth + 1.5 * slack + 1e-4);
    // Moving B out along +n by the overlap found must end the penetration: right axis, right sign.
    expect(overlap(a, b, m!.n)).toBeLessThan(depth + 1.5 * slack + 1e-4);
    if (Math.abs(deepest - depth) < 2e-5) exact++;
  }
  expect(touching).toBeGreaterThan(PAIRS * 0.4);
  expect(edges).toBeGreaterThan(touching * 0.05);
  expect(exact / touching).toBeGreaterThan(0.95);
});

test('boxes that barely touch are never lost to the axis preference, fresh or after a small motion', async () => {
  // Every pair overlaps by exactly 1 mm along its best axis, where the preference for faces and for last step's axis bites most.
  const rng = createRng(77);
  const press = (a: Solid, b: Solid): void => {
    const { depth, axis } = leastOverlap(boxOf(a), boxOf(b));
    b.pos = v3.addScaled(b.pos, axis, depth - 1e-3);
  };
  const solids: Solid[] = [];
  for (let i = 0; i < PAIRS; i++) {
    const half = (): Vec3 => [rng.range(0.3, 0.6), rng.range(0.3, 0.6), rng.range(0.3, 0.6)];
    const at: Vec3 = [rng.range(-20, 20), rng.range(0, 20), rng.range(-20, 20)];
    const a: Solid = { shape: { type: 'box', half: half() }, pos: at, rot: randomQuat(rng) };
    const b: Solid = { shape: { type: 'box', half: half() }, pos: v3.addScaled(at, randomDirection(rng), 0.7), rot: randomQuat(rng) };
    press(a, b);
    solids.push(a, b);
  }
  const bench = await Bench.create(solids, { pairs: Array.from({ length: PAIRS }, (_, i): [number, number] => [2 * i, 2 * i + 1]) });
  for (let step = 0; step < 4; step++) {
    const found = new Map((await bench.run()).map((m) => [m.colliderA / 2, m]));
    for (let i = 0; i < PAIRS; i++) {
      const a = bench.solids[2 * i]!, b = bench.solids[2 * i + 1]!, { depth } = leastOverlap(boxOf(a), boxOf(b)), m = found.get(i);
      expect(m, `pair ${i}, step ${step}`).toBeDefined();
      if (step === 0) checkManifold(m!, a, b);
      // The preference is at most 2.2 mm with the default slop, and twice that when last step's axis adds its bonus.
      const deepest = Math.max(...m!.contacts.map((c) => c.depth));
      expect(deepest).toBeGreaterThan(depth - (step === 0 ? 1e-4 : 2.3e-3));
      expect(deepest).toBeLessThan(depth + 2 * 2.3e-3);
      const next: Solid = {
        ...b, pos: v3.addScaled(b.pos, randomDirection(rng), 0.02),
        rot: quat.mul(quat.fromRotationVector(v3.scale(randomDirection(rng), 0.03)), b.rot!),
      };
      press(a, next);
      bench.move(2 * i + 1, next.pos, next.rot!);
    }
  }
  bench.destroy();
});

test('nearly aligned boxes always hold together with enough contacts', async () => {
  // The configurations piles are made of: face to face with a small tilt. Every support must have at least two spread points.
  const rng = createRng(5);
  const solids: Solid[] = [];
  for (let i = 0; i < 1000; i++) {
    const at: Vec3 = [rng.range(-50, 50), rng.range(0, 30), rng.range(-50, 50)];
    const tilt = quat.fromRotationVector([rng.range(-3e-3, 3e-3), rng.range(-3, 3), rng.range(-3e-3, 3e-3)]);
    solids.push({ shape: { type: 'box', half: [0.5, 0.5, 0.5] }, pos: at },
      { shape: { type: 'box', half: [0.5, 0.5, 0.5] }, pos: v3.add(at, [rng.range(-0.3, 0.3), 0.998, rng.range(-0.3, 0.3)]), rot: tilt });
  }
  const bench = await Bench.create(solids, { pairs: Array.from({ length: 1000 }, (_, i): [number, number] => [2 * i, 2 * i + 1]) });
  const list = await bench.run();
  expect(list).toHaveLength(1000);
  for (const m of list) {
    checkManifold(m, solids[m.colliderA]!, solids[m.colliderB]!);
    expect(m.n[1]).toBeGreaterThan(0.9999);
    expect(m.contacts).toHaveLength(4);
    // B's centre of mass is above the support polygon, with room on every side.
    const p = m.contacts.map((c) => [c.rB[0], c.rB[2]] as const).toSorted((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));
    const room = p.map((a, i) => { const b = p[(i + 1) % 4]!; return (a[0] * b[1] - a[1] * b[0]) / Math.hypot(b[0] - a[0], b[1] - a[1]); });
    expect(Math.min(...room)).toBeGreaterThan(0.05);
  }
  bench.destroy();
});

/** Distance between the core segment of a round shape and a point set, by brute force refinement of a convex function. */
function minimise(f: (t: number) => number): number {
  let lo = -1, hi = 1;
  for (let i = 0; i < 80; i++) {
    const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
    if (f(a) <= f(b)) hi = b; else lo = a;
  }
  return f((lo + hi) / 2);
}
function core(s: Solid): { centre: Vec3; half: Vec3; radius: number } {
  const { pos, rot } = colliderPose(s);
  if (s.shape.type === 'sphere') return { centre: pos, half: [0, 0, 0], radius: s.shape.radius };
  if (s.shape.type === 'capsule') return { centre: pos, half: quat.rotate(rot, [0, s.shape.halfLength, 0]), radius: s.shape.radius };
  throw new Error('not round');
}
const pointOn = (c: ReturnType<typeof core>, t: number): Vec3 => v3.addScaled(c.centre, c.half, t);

const roundShape = (rng: Rng): Shape => (rng.next() < 0.4
  ? { type: 'sphere', radius: rng.range(0.05, 0.4) }
  : { type: 'capsule', radius: rng.range(0.05, 0.3), halfLength: rng.range(0.05, 0.8) });

test('spheres and capsules agree with brute-force distances', async () => {
  const { solids, found } = await runRandom(23, roundShape, roundShape, (rng) => rng.range(0, 1));
  let touching = 0;
  for (let i = 0; i < PAIRS; i++) {
    const a = core(solids[2 * i]!), b = core(solids[2 * i + 1]!), m = found.get(i);
    const distance = minimise((s) => minimise((t) => v3.distance(pointOn(a, s), pointOn(b, t))));
    const depth = a.radius + b.radius - distance;
    if (depth < -MARGIN - 1e-4) { expect(m).toBeUndefined(); continue; }
    if (depth < -MARGIN + 1e-4) continue;
    expect(m, `pair ${i}, depth ${depth}`).toBeDefined();
    touching++;
    // A second contact between nearly parallel capsules sits slightly off the surfaces, by at most the angle squared.
    checkManifold(m!, solids[2 * i]!, solids[2 * i + 1]!, m!.contacts.length > 1 ? 0.01 : 2e-4);
    const deepest = Math.max(...m!.contacts.map((c) => c.depth));
    expect(Math.abs(deepest - depth)).toBeLessThan(m!.contacts.length > 1 ? 0.021 * Math.min(a.radius, b.radius) : 1e-4);
    // The normal is the direction of steepest separation, so a small step along it opens the distance by just that much.
    if (distance > 1e-3) {
      const moved = minimise((s) => minimise((t) => v3.distance(pointOn(a, s), v3.addScaled(pointOn(b, t), m!.n, 1e-3))));
      expect(moved - distance).toBeGreaterThan(0.98e-3);
    }
  }
  expect(touching).toBeGreaterThan(PAIRS * 0.4);
});

describe.each([['round is A', true], ['box is A', false]] as const)('round shapes against boxes, %s', (_, roundFirst) => {
  test('agree with brute-force distances outside and with a separating-axis reference inside', async () => {
    const size = (rng: Rng): Shape => ({ type: 'box', half: [rng.range(0.1, 0.6), rng.range(0.1, 0.6), rng.range(0.1, 0.6)] });
    const { solids, found } = await runRandom(roundFirst ? 37 : 41, roundFirst ? roundShape : size, roundFirst ? size : roundShape, (rng) => rng.range(0, 1.3));
    let outside = 0, inside = 0;
    for (let i = 0; i < PAIRS; i++) {
      const sA = solids[2 * i]!, sB = solids[2 * i + 1]!, m = found.get(i);
      const r = core(roundFirst ? sA : sB), b = boxOf(roundFirst ? sB : sA);
      const local = (p: Vec3): Vec3 => { const d = v3.sub(p, b.centre); return [v3.dot(d, b.axes[0]!), v3.dot(d, b.axes[1]!), v3.dot(d, b.axes[2]!)]; };
      const toBox = (p: Vec3): number => Math.hypot(...local(p).map((x, k) => Math.max(0, Math.abs(x) - b.half[k]!)));
      const distance = minimise((t) => toBox(pointOn(r, t)));
      if (r.radius - distance < -MARGIN - 1e-4) { expect(m).toBeUndefined(); continue; }
      if (r.radius - distance < -MARGIN + 1e-4) continue;
      expect(m, `pair ${i}`).toBeDefined();
      const deepest = Math.max(...m!.contacts.map((c) => c.depth));
      const outward = roundFirst ? v3.neg(m!.n) : m!.n; // from the box to the round shape
      if (distance > 2e-3 * r.radius) {
        outside++;
        // Over a face, the face normal is used even if the capsule tilts. Where the edge of the face cuts it, the contact is on the ball inside it.
        const upright = Math.abs(v3.dot(r.half, outward)) / Math.max(v3.length(r.half), 1e-9);
        checkManifold(m!, sA, sB, m!.contacts[0]!.feature > 0 ? 0.006 * r.radius + r.radius * (1 - Math.sqrt(1 - Math.min(1, upright ** 2))) : 2e-4);
        expect(Math.abs(deepest - (r.radius - distance))).toBeLessThan(m!.contacts[0]!.feature > 0 ? 0.02 * r.radius + 1e-4 : 1e-4);
        const moved = minimise((t) => toBox(v3.addScaled(pointOn(r, t), outward, 1e-4)));
        expect(moved - distance).toBeGreaterThan(0.97e-4);
      } else if (distance === 0) {
        // Segment against box: three face axes and three edge axes.
        const c = local(r.centre), h = local(v3.add(r.centre, r.half)).map((x, k) => x - c[k]!) as Vec3;
        const separations: number[] = b.half.map((half, k) => Math.abs(c[k]!) - half - Math.abs(h[k]!));
        for (const e of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) {
          const l = v3.cross(e, h), size2 = v3.length(l);
          if (size2 > 0.02 * v3.length(h) && size2 > 0) separations.push((Math.abs(v3.dot(l, c)) - v3.dot(l.map(Math.abs) as Vec3, b.half)) / size2);
        }
        const depth = r.radius - Math.max(...separations);
        // Shallower than this is the seam between the two methods, where either answer is right.
        if (depth < r.radius * 1.002) continue;
        inside++;
        const slack = 0.01 * Math.min(r.radius, ...b.half) + 1e-4;
        expect(deepest).toBeGreaterThan(depth - 1e-4);
        expect(deepest).toBeLessThan(depth + slack);
        // Leaving along the normal by that much must be enough: right axis, right sign.
        const lowest = Math.min(...[-1, 1].map((t) => v3.dot(v3.sub(pointOn(r, t), b.centre), outward)));
        expect(Math.abs(extent(b, outward) - lowest + r.radius - deepest)).toBeLessThan(slack);
      }
    }
    expect(outside).toBeGreaterThan(PAIRS * 0.2);
    expect(inside).toBeGreaterThan(PAIRS * 0.1);
  });
});
