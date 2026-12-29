import { describe, expect, it } from 'vitest';
import { ContactSet, SOLID_BOX, SOLID_CAPSULE, SOLID_CYLINDER, SOLID_HULL, SOLID_PLANE, SOLID_SPHERE, collide, type Solid, type SolidKind } from '../../src/cpu/collide.ts';
import { hullOf, hullReach, placedHull } from '../../src/math/hull.ts';
import * as mat3 from '../../src/math/mat3.ts';
import * as Q from '../../src/math/quat.ts';
import { createRng, type Rng } from '../../src/math/rng.ts';
import * as v3 from '../../src/math/vec.ts';
import type { Quat, Vec3 } from '../../src/scene/types.ts';

const I: Quat = [0, 0, 0, 1];
const make = (kind: SolidKind, p: Vec3, q: Quat, half: Vec3, radius: number): Solid =>
  ({ kind, p: Float64Array.from(p), R: Float64Array.from(mat3.fromQuat(q)), half: Float64Array.from(half), radius });
const cylinder = (p: Vec3, r: number, h: number, q = I): Solid => make(SOLID_CYLINDER, p, q, [0, h, 0], r);
const box = (p: Vec3, half: Vec3, q = I): Solid => make(SOLID_BOX, p, q, half, 0);
const hullFrom = (points: Vec3[], p: Vec3, q = I): Solid => {
  const { shape } = placedHull(points);
  return { ...make(SOLID_HULL, p, q, hullReach(shape.points), 0), hull: hullOf(shape.points) };
};
const ground = make(SOLID_PLANE, [0, 0, 0], I, [0, 0, 0], 0);
const cube = (h: number): Vec3[] => Array.from({ length: 8 }, (_, i): Vec3 => [i & 1 ? h : -h, i & 2 ? h : -h, i & 4 ? h : -h]);

const turn = (rng: Rng): Quat => Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
const direction = (rng: Rng): Vec3 => v3.normalize([rng.gauss(), rng.gauss(), rng.gauss()]);

/** How far a shape reaches in a direction, without the code under test. */
function reach({ kind, p, R, half, radius, hull }: Solid, [x, y, z]: Vec3): number {
  const u = R[0]! * x + R[3]! * y + R[6]! * z, v = R[1]! * x + R[4]! * y + R[7]! * z, w = R[2]! * x + R[5]! * y + R[8]! * z;
  const from = p[0]! * x + p[1]! * y + p[2]! * z, [a, b, c] = half as unknown as Vec3;
  switch (kind) {
    case SOLID_BOX: return from + Math.abs(u) * a + Math.abs(v) * b + Math.abs(w) * c;
    case SOLID_CYLINDER: return from + Math.abs(v) * b + radius * Math.hypot(u, w);
    case SOLID_HULL: { let most = -Infinity; for (const q of hull!.vertices) most = Math.max(most, u * q[0] + v * q[1] + w * q[2]); return from + most; }
    default: return from + Math.abs(v) * b + radius;
  }
}
const apart = (a: Solid, b: Solid, n: Vec3): number => -reach(b, [-n[0], -n[1], -n[2]]) - reach(a, n);

const SAMPLES = Array.from({ length: 1500 }, (_, i): Vec3 => {
  const y = 1 - (2 * i + 1) / 1500, a = i * 2.399963, r = Math.sqrt(1 - y * y);
  return [r * Math.cos(a), y, r * Math.sin(a)];
});
const COARSE = SAMPLES.filter((_, i) => i % 15 === 0);
/** Largest separation over all directions: a climb from the best few of many. */
function reference(a: Solid, b: Solid, extra: Vec3): number {
  const starts = [...SAMPLES, extra].map((n) => ({ n, s: apart(a, b, n) })).sort((x, y) => y.s - x.s).slice(0, 5);
  let best = -Infinity;
  for (let { n, s } of starts) {
    for (let step = 0.05; step > 1e-6;) {
      const u = v3.anyPerpendicular(n), w = v3.cross(n, u);
      let better = false;
      for (let k = 0; k < 8 && !better; k++) {
        const c = (k * Math.PI) / 4, m = v3.normalize(v3.add(n, v3.add(v3.scale(u, step * Math.cos(c)), v3.scale(w, step * Math.sin(c))))), t = apart(a, b, m);
        if (t > s + 1e-9) { n = m; s = t; better = true; }
      }
      if (!better) step *= 0.5;
    }
    best = Math.max(best, s);
  }
  return best;
}

const shapes: Record<string, (rng: Rng, size: number) => (p: Vec3, q: Quat) => Solid> = {
  drum: (rng, s) => { const r = s * rng.range(0.4, 1), h = s * rng.range(0.4, 1); return (p, q) => cylinder(p, r, h, q); },
  coin: (rng, s) => { const r = s * rng.range(0.5, 1); return (p, q) => cylinder(p, r, 0.06 * r, q); },
  rod: (rng, s) => { const r = s * rng.range(0.05, 0.1); return (p, q) => cylinder(p, r, s, q); },
  rubble: (rng, s) => { const points = Array.from({ length: 6 + rng.int(14) }, () => v3.scale(direction(rng), s * rng.range(0.6, 1))); return (p, q) => hullFrom(points, p, q); },
  wedge: (_, s) => (p, q) => hullFrom([[-s, -s / 2, -s / 2], [s, -s / 2, -s / 2], [-s, s / 2, -s / 2], [-s, -s / 2, s / 2], [s, -s / 2, s / 2], [-s, s / 2, s / 2]], p, q),
  box: (rng, s) => { const half: Vec3 = [s * rng.range(0.2, 1), s * rng.range(0.2, 1), s * rng.range(0.2, 1)]; return (p, q) => box(p, half, q); },
  ball: (rng, s) => { const r = s * rng.range(0.3, 1); return (p, q) => make(SOLID_SPHERE, p, q, [0, 0, 0], r); },
  capsule: (rng, s) => { const r = s * rng.range(0.1, 0.4); return (p, q) => make(SOLID_CAPSULE, p, q, [0, 0.6 * s, 0], r); },
};
/** What is pushed further into something thin than that may as well come out on the other side. */
const thinnest = (s: Solid): number => Math.min(...[...s.half].filter((x) => x > 0), s.radius || Infinity);
const NEW = ['drum', 'coin', 'rod', 'rubble', 'wedge'];
const pairs = Object.keys(shapes).flatMap((a, i, all) => all.slice(i).map((b) => [a, b] as const)).filter(([a]) => NEW.includes(a));

describe('the normal', () => {
  it.each(pairs)('%s against %s is the direction of least overlap', (one, other) => {
    const rng = createRng(one.length * 31 + other.charCodeAt(1)), set = new ContactSet();
    let worst = 0, missed = 0, rounds = 0;
    for (let k = 0; k < 25; k++) {
      const size = 10 ** rng.range(-1.7, 0.3), a = shapes[one]!(rng, size)([0, 0, 0], turn(rng)), at = shapes[other]!(rng, size * rng.range(0.5, 1.5)), q = turn(rng), d = direction(rng);
      // Move them together until they overlap by a few percent, or almost touch.
      let far = 0, near = 4 * size;
      for (let i = 0; i < 14; i++) { const mid = (far + near) / 2; if (roughly(a, at(v3.scale(d, mid), q), d) > 0) near = mid; else far = mid; }
      near -= reference(a, at(v3.scale(d, near), q), d);
      const thin = Math.min(thinnest(a), thinnest(at(d, q))), b = at(v3.scale(d, near - 0.3 * thin * rng.next()), q), want = reference(a, b, d);
      if (want < -0.35 * thin || want > 0.02 * size) continue;
      rounds++;
      const count = collide(a, b, 0.05 * size, set);
      const n: Vec3 = [set.n[0]!, set.n[1]!, set.n[2]!];
      if (count === 0) { if (want < 0) missed++; continue; }
      expect(v3.length(n)).toBeCloseTo(1, 9);
      const got = apart(a, b, n);
      worst = Math.max(worst, (want - got) / size);
      // No point is deeper than the shapes are, one is about as deep, and those on the surfaces are.
      const depths = [...set.depth.subarray(0, count)];
      expect(Math.max(...depths)).toBeLessThan(-got + 2e-3 * size);
      expect(Math.max(...depths)).toBeGreaterThan(-got - 0.06 * size);
      expect(new Set(set.feature.subarray(0, count)).size).toBe(count);
    }
    expect(rounds).toBeGreaterThan(12);
    expect(missed).toBe(0);
    // The search for the closest points of two rims, or a rim and an edge, may end in the second best place.
    expect(worst).toBeLessThan(0.04);
  });
});

/** Rough separation along the line between the centres. */
const roughly = (a: Solid, b: Solid, d: Vec3): number => COARSE.reduce((most, n) => Math.max(most, apart(a, b, n)), apart(a, b, d));

const depthsOf = (s: ContactSet): number[] => [...s.depth.subarray(0, s.count)];

describe('cylinders', () => {
  const set = new ContactSet();
  const lying = Q.fromAxisAngle([0, 0, 1], Math.PI / 2);

  it('stand on four points of the cap, whatever they stand on', () => {
    for (const [under, y] of [[ground, 0], [box([0, -1, 0], [2, 1, 2]), 0], [cylinder([0, -0.5, 0], 0.7, 0.5), 0], [hullFrom(cube(1), [0, -1, 0]), 0]] as const) {
      for (const angle of [0, 0.3, 2]) {
        expect(collide(cylinder([0, y + 0.398, 0], 0.5, 0.4, Q.fromAxisAngle([0, 1, 0], angle)), under, 0.01, set)).toBe(4);
        depthsOf(set).forEach((d) => expect(d).toBeCloseTo(0.002, 9));
        expect(set.n[1]).toBeCloseTo(-1, 9);
      }
    }
  });

  it('lie on both ends of a line, on a floor, an edge, a drum and each other', () => {
    const others: Solid[] = [ground, box([0, -1, 0], [2, 1, 2]), hullFrom([[-2, 0, 0], [2, 0, 0], [-2, -1, 1], [2, -1, 1], [-2, -1, -1], [2, -1, -1]], [0, -2 / 3, 0]), cylinder([0, -1, 0], 1, 2, lying)];
    for (const under of others) {
      for (const roll of [0, 0.4, 1.7]) {
        expect(collide(cylinder([0.1, 0.298, 0], 0.3, 0.8, Q.mul(Q.fromAxisAngle([1, 0, 0], roll), lying)), under, 0.01, set)).toBe(2);
        depthsOf(set).forEach((d) => expect(d).toBeCloseTo(0.002, 6));
        expect([...set.feature.subarray(0, 2)].sort((a, b) => a - b)).toEqual([4, 12]);
        expect(Math.abs(set.pA[0]! - set.pA[3]!)).toBeCloseTo(1.6, 6);
      }
    }
  });

  it('roll over a step without a jerk', () => {
    const step = box([-1, -0.5, 0], [1, 0.5, 2]), q = Q.fromAxisAngle([1, 0, 0], Math.PI / 2);
    let last: Vec3 | null = null;
    for (let x = -0.05; x < 0.28; x += 0.001) {
      const s = Math.max(0, x);
      expect(collide(cylinder([x, Math.sqrt(0.09 - s * s) - 0.001, 0], 0.3, 0.8, q), step, 0.01, set)).toBe(2);
      const n: Vec3 = [set.n[0]!, set.n[1]!, set.n[2]!];
      if (last) expect(v3.distance(n, last)).toBeLessThan(0.02 + 0.004 * (s / Math.sqrt(0.09 - s * s)));
      last = n;
      expect(set.depth[0]).toBeGreaterThan(0);
    }
    expect(last![0]).toBeLessThan(-0.85);
  });

  it('touch in the lowest point of the rim when they are tilted', () => {
    for (const under of [ground, box([0, -1, 0], [3, 1, 3])]) {
      for (const tilt of [0.01, 0.1, 0.6, 1.2]) {
        const q = Q.fromAxisAngle([0.6, 0, 0.8], tilt), y = 0.4 * Math.cos(tilt) + 0.5 * Math.sin(tilt) - 0.001;
        expect(collide(cylinder([0, y, 0], 0.5, 0.4, q), under, 1e-4, set)).toBeGreaterThan(0);
        expect(Math.max(...depthsOf(set))).toBeCloseTo(0.001, 6);
      }
    }
  });

  it('see an edge coming that their rim is about to miss', () => {
    // A wheel that leans a little, just before it comes down with its rim beside a low block: the face of the block is nearly the best direction,
    // but nothing lies over it.
    const wheel = Q.mul([0.22640569765289792, 0.021102913301839978, 0.009003271141652145, -0.9737628398276603], Q.fromAxisAngle([0, 0, 1], -Math.PI / 2));
    const block = box([-0.6784858675673604, 0.020727832117117942, -5.25887819537893], [0.239, 0.0307, 0.1635], [0, 0.9178357643755355, 0, 0.39696033760714244]);
    for (let y = 0.375; y > 0.33; y -= 0.0005) {
      const a = cylinder([-0.8393898532563207, y, -5.07304958931812], 0.3, 0.11, wheel), want = reference(a, block, [0, -1, 0]);
      expect(collide(a, block, 0.05, set)).toBeGreaterThan(0);
      expect(Math.max(...depthsOf(set))).toBeCloseTo(-want, 3);
      // The point lies on the block.
      const x = set.pB[0]! - block.p[0]!, z = set.pB[2]! - block.p[2]!;
      expect(Math.abs(block.R[0]! * x + block.R[6]! * z)).toBeLessThan(0.241);
      expect(Math.abs(block.R[2]! * x + block.R[8]! * z)).toBeLessThan(0.166);
    }
  });

  it('are never lost before they touch', () => {
    const rng = createRng(77);
    let seen = 0;
    for (const other of ['box', 'wedge', 'rubble', 'drum', 'coin']) {
      for (let k = 0; k < 60; k++) {
        const a = shapes.drum!(rng, 0.5)([0, 0, 0], turn(rng)), at = shapes[other]!(rng, 0.5), q = turn(rng), d = direction(rng);
        let far = 0, near = 3;
        for (let i = 0; i < 16; i++) { const mid = (far + near) / 2; if (roughly(a, at(v3.scale(d, mid), q), d) > 0.003) near = mid; else far = mid; }
        near -= reference(a, at(v3.scale(d, near), q), d) - 0.003;
        const b = at(v3.scale(d, near), q);
        if (reference(a, b, d) < 0.045) { seen++; expect(collide(a, b, 0.05, set), `${other} ${k}`).toBeGreaterThan(0); }
      }
    }
    expect(seen).toBeGreaterThan(250);
  });

  it('half over the edge of a table keep a wide base', () => {
    const table = box([0, -1, 0], [1, 1, 1]);
    expect(collide(cylinder([0.95, 0.099, 0], 0.3, 0.1), table, 0.01, set)).toBe(4);
    const x = [0, 1, 2, 3].map((i) => set.pA[3 * i]!), z = [0, 1, 2, 3].map((i) => set.pA[3 * i + 2]!);
    expect(Math.max(...x)).toBeCloseTo(1, 3);
    expect(Math.min(...x)).toBeLessThan(0.7);
    expect(Math.max(...z) - Math.min(...z)).toBeGreaterThan(0.5);
  });
});

describe('hulls', () => {
  const set = new ContactSet(), boxes = new ContactSet();

  it('agree with boxes', () => {
    const rng = createRng(12);
    let compared = 0;
    for (let k = 0; k < 300; k++) {
      const p = v3.scale(direction(rng), rng.range(0.9, 1.6)), q = turn(rng), r = turn(rng);
      const n = collide(box([0, 0, 0], [0.5, 0.5, 0.5], q), box(p, [0.5, 0.5, 0.5], r), 0.02, boxes);
      const m = collide(hullFrom(cube(0.5), [0, 0, 0], q), hullFrom(cube(0.5), p, r), 0.02, set);
      expect(n > 0 && Math.max(...depthsOf(boxes)) > 0.01).toBe(m > 0 && Math.max(...depthsOf(boxes)) > 0.01);
      if (n === 0 || m === 0) continue;
      compared++;
      expect(Math.abs(Math.max(...depthsOf(set)) - Math.max(...depthsOf(boxes)))).toBeLessThan(0.03);
    }
    expect(compared).toBeGreaterThan(80);
  });

  it('rest on the corners of a face', () => {
    for (const under of [ground, box([0, -1, 0], [2, 1, 2]), hullFrom(cube(1), [0, -1, 0])]) {
      expect(collide(hullFrom(cube(0.5), [0.1, 0.499, 0.2]), under, 0.01, set)).toBe(4);
      depthsOf(set).forEach((d) => expect(d).toBeCloseTo(0.001, 9));
    }
  });
});

describe('any order', () => {
  it('gives the same contacts', () => {
    const rng = createRng(3), ab = new ContactSet(), ba = new ContactSet();
    for (const [one, other] of pairs) {
      for (let k = 0; k < 12; k++) {
        const a = shapes[one]!(rng, 0.5)([1, 2, 3], turn(rng)), b = shapes[other]!(rng, 0.5)(v3.add([1, 2, 3], v3.scale(direction(rng), rng.range(0.2, 0.9))), turn(rng));
        const n = collide(a, b, 0.02, ab), m = collide(b, a, 0.02, ba);
        if (one === other || (shapes[one] !== shapes[other] && a.kind === b.kind)) continue;
        // Two polyhedra prefer the faces of the first.
        if ([SOLID_BOX, SOLID_HULL].includes(a.kind as 0) && [SOLID_BOX, SOLID_HULL].includes(b.kind as 0)) continue;
        expect(n).toBe(m);
        for (let i = 0; i < n; i++) expect(ab.depth[i]).toBeCloseTo(ba.depth[i]!, 6);
      }
    }
  });

  it('is finite in every special position', () => {
    const special = [I, Q.fromAxisAngle([1, 0, 0], Math.PI / 2), Q.fromAxisAngle([0, 0, 1], Math.PI / 2), Q.fromAxisAngle([0, 1, 0], Math.PI / 4)], rng = createRng(9);
    for (const [one, other] of pairs) {
      const f = shapes[one]!(rng, 0.5), g = shapes[other]!(rng, 0.5);
      for (const q of special) for (const p of [[0, 0, 0], [0, 0.4, 0], [0.3, 0, 0], [0, 0, 1e-9], [0.5, 0.5, 0]] as Vec3[]) {
        const n = collide(f([0, 0, 0], q), g(p, I), 0.02, new ContactSet());
        const s = new ContactSet();
        collide(f([0, 0, 0], q), g(p, I), 0.02, s);
        for (let i = 0; i < n; i++) expect(Number.isFinite(s.depth[i]! + s.pA[3 * i]! + s.pB[3 * i + 1]! + s.n[0]!)).toBe(true);
      }
    }
  });
});
