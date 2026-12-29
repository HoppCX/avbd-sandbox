import { describe, expect, it } from 'vitest';
import {
  collide, ContactSet, SOLID_BOX, SOLID_CAPSULE, SOLID_PLANE, SOLID_SPHERE, type Solid, type SolidKind,
} from '../../src/cpu/collide.ts';
import * as M from '../../src/math/mat3.ts';
import * as Q from '../../src/math/quat.ts';
import { createRng } from '../../src/math/rng.ts';
import * as V from '../../src/math/vec.ts';
import type { Quat, Vec3 } from '../../src/scene/types.ts';

const I: Quat = [0, 0, 0, 1];
const make = (kind: SolidKind, p: Vec3, q: Quat, half: Vec3, radius: number): Solid => ({
  kind, p: Float64Array.from(p), R: Float64Array.from(M.fromQuat(q)), half: Float64Array.from(half), radius,
});
const box = (p: Vec3, half: Vec3, q: Quat = I): Solid => make(SOLID_BOX, p, q, half, 0);
const sphere = (p: Vec3, r: number): Solid => make(SOLID_SPHERE, p, I, [0, 0, 0], r);
const capsule = (p: Vec3, r: number, h: number, q: Quat = I): Solid => make(SOLID_CAPSULE, p, q, [0, h, 0], r);
const plane = (p: Vec3 = [0, 0, 0], q: Quat = I): Solid => make(SOLID_PLANE, p, q, [0, 0, 0], 0);

const set = new ContactSet();
const contact = (i: number) => ({
  pA: Array.from(set.pA.subarray(3 * i, 3 * i + 3)) as Vec3, pB: Array.from(set.pB.subarray(3 * i, 3 * i + 3)) as Vec3, depth: set.depth[i], feature: set.feature[i],
});
const all = (): ReturnType<typeof contact>[] => Array.from({ length: set.count }, (_, i) => contact(i));
const deepest = (): number => Math.max(...set.depth.slice(0, set.count));

const axis = (s: Solid, i: 0 | 1 | 2): Vec3 => [s.R[i], s.R[i + 3], s.R[i + 6]];
/** Signed distance from a point to the surface of a solid, negative inside. */
function distance(s: Solid, p: Vec3): number {
  const d = V.sub(p, [s.p[0], s.p[1], s.p[2]]);
  const l: Vec3 = [V.dot(d, axis(s, 0)), V.dot(d, axis(s, 1)), V.dot(d, axis(s, 2))];
  if (s.kind === SOLID_PLANE) return l[1];
  if (s.kind === SOLID_BOX) {
    const o: Vec3 = [Math.abs(l[0]) - s.half[0], Math.abs(l[1]) - s.half[1], Math.abs(l[2]) - s.half[2]];
    return V.length([Math.max(0, o[0]), Math.max(0, o[1]), Math.max(0, o[2])]) + Math.min(0, Math.max(...o));
  }
  const y = Math.max(-s.half[1], Math.min(s.half[1], l[1]));
  return V.length([l[0], l[1] - y, l[2]]) - s.radius;
}
/** Overlap of two boxes along a direction: positive when the projections intersect. */
function overlap(a: Solid, b: Solid, n: Vec3): number {
  const reach = (s: Solid): number => ([0, 1, 2] as const).reduce<number>((r, i) => r + s.half[i] * Math.abs(V.dot(axis(s, i), n)), 0);
  return reach(a) + reach(b) - Math.abs(V.dot(V.sub([b.p[0], b.p[1], b.p[2]], [a.p[0], a.p[1], a.p[2]]), n));
}
/** Penetration depth of two boxes: the least overlap over all 15 candidate axes. */
function boxDepth(a: Solid, b: Solid): number {
  let best = Infinity;
  const axes: Vec3[] = [0, 1, 2].flatMap((i) => [axis(a, i as 0), axis(b, i as 0)]);
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) {
    const c = V.cross(axis(a, i as 0), axis(b, k as 0));
    if (V.length(c) > 1e-6) axes.push(V.normalize(c));
  }
  for (const n of axes) best = Math.min(best, overlap(a, b, n));
  return best;
}

describe('normal, depth and witness points', () => {
  it('points from A to B, with positive depth when touching', () => {
    expect(collide(sphere([0, 0, 0], 1), sphere([1.5, 0, 0], 1), 0, set)).toBe(1);
    expect([...set.n]).toEqual([1, 0, 0]);
    expect(contact(0).depth).toBeCloseTo(0.5, 12);
    expect(contact(0).pA).toEqual([1, 0, 0]);
    expect(contact(0).pB).toEqual([0.5, 0, 0]);
  });
  it('puts the normal of a solid on the ground downwards', () => {
    for (const s of [box([0, 0.4, 0], [0.5, 0.5, 0.5]), sphere([0, 0.4, 0], 0.5), capsule([0, 0.4, 0], 0.2, 0.3)]) {
      collide(s, plane(), 0, set);
      expect([...set.n].map((v) => v + 0)).toEqual([0, -1, 0]);
      expect(deepest()).toBeCloseTo(0.1, 12);
    }
  });
  it('gives the mirrored result when the pair is swapped, for every pair of shapes', () => {
    const rng = createRng(3);
    const q = () => Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
    const kinds = [
      (p: Vec3) => box(p, [0.5, 0.3, 0.4], q()), (p: Vec3) => sphere(p, 0.4), (p: Vec3) => capsule(p, 0.2, 0.4, q()), () => plane([0, -0.2, 0]),
    ];
    let touching = 0;
    for (let n = 0; n < 400; n++) {
      const a = kinds[n % 4]([0, 0, 0]);
      const b = kinds[Math.floor(n / 4) % 4]([rng.range(-0.7, 0.7), rng.range(-0.7, 0.7), rng.range(-0.7, 0.7)]);
      collide(a, b, 0.05, set);
      const [first, normal] = [all(), [...set.n]];
      collide(b, a, 0.05, set);
      expect(set.count > 0).toBe(first.length > 0);
      if (!first.length) continue;
      touching++;
      // Two boxes that touch equally deep along several axes may pick another one; compare what is unambiguous.
      expect(deepest()).toBeCloseTo(Math.max(...first.map((c) => c.depth)), 1);
      if (a.kind === SOLID_BOX && b.kind === SOLID_BOX) continue;
      expect(set.count).toBe(first.length);
      normal.forEach((v, i) => expect(set.n[i]).toBeCloseTo(-v, 9));
    }
    expect(touching).toBeGreaterThan(150);
  });
  it('puts witness points on both surfaces', () => {
    const rng = createRng(5);
    const q = () => Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
    const kinds = [(p: Vec3) => box(p, [0.5, 0.3, 0.4], q()), (p: Vec3) => sphere(p, 0.4), (p: Vec3) => capsule(p, 0.2, 0.4, q())];
    let count = 0;
    for (let n = 0; n < 900; n++) {
      const a = kinds[n % 3]([0, 0, 0]);
      const b = kinds[Math.floor(n / 3) % 3](V.scale(V.normalize([rng.gauss(), rng.gauss(), rng.gauss()]), rng.range(0.5, 1.1)));
      if (!collide(a, b, 0.05, set)) continue;
      const n3: Vec3 = [set.n[0], set.n[1], set.n[2]];
      expect(V.length(n3)).toBeCloseTo(1, 9);
      for (const c of all()) {
        count++;
        // The deepest contact lies on both surfaces. The second end of a tilted capsule may lie just inside its own
        // surface, which understates that depth but never overstates it.
        // Beyond 0.3 m the shapes have practically swallowed each other and only the direction still matters.
        if (deepest() > 0.3) continue;
        for (const d of [distance(a, c.pA), distance(b, c.pB)]) {
          expect(d).toBeLessThan(2e-3);
          if (c.depth === deepest()) expect(d).toBeGreaterThan(-2e-3);
        }
        expect(c.depth).toBeCloseTo(V.dot(n3, V.sub(c.pA, c.pB)), 12);
        expect(c.depth).toBeGreaterThan(-0.05 - 1e-9);
      }
    }
    expect(count).toBeGreaterThan(500);
  });
});

describe('separation', () => {
  it('matches exact distances for round shapes', () => {
    collide(capsule([0, 0, 0], 0.2, 1), sphere([0.5, 0.7, 0], 0.1), 0.5, set);
    expect(contact(0).depth).toBeCloseTo(-0.2, 12);
    collide(capsule([0, 0, 0], 0.2, 1), sphere([0, 1.5, 0], 0.1), 0.5, set);
    expect(contact(0).depth).toBeCloseTo(-0.2, 12);
    // Crossed capsules, closest in the middle.
    collide(capsule([0, 0, 0], 0.2, 1), capsule([0.3, 0, 0], 0.2, 1, Q.fromAxisAngle([1, 0, 0], Math.PI / 2)), 0.5, set);
    expect(set.count).toBe(1);
    expect(contact(0).depth).toBeCloseTo(0.1, 12);
  });
  it('handles a sphere centre inside a box', () => {
    collide(sphere([0.4, 0, 0], 0.2), box([0, 0, 0], [0.5, 1, 1]), 0, set);
    expect(set.n[0]).toBeCloseTo(-1, 12);
    expect(contact(0).depth).toBeCloseTo(0.3, 9);
  });
  it('respects the margin', () => {
    const a = box([0, 0, 0], [0.5, 0.5, 0.5]);
    const b = box([0, 1.08, 0], [0.5, 0.5, 0.5]);
    expect(collide(a, b, 0.05, set)).toBe(0);
    expect(collide(a, b, 0.1, set)).toBe(4);
    expect(deepest()).toBeCloseTo(-0.08, 9);
  });
});

describe('boxes', () => {
  it('finds the penetration depth of random pairs, within the face bias', () => {
    const rng = createRng(11);
    let hit = 0;
    for (let n = 0; n < 2000; n++) {
      const q = () => Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
      const a = box([0, 0, 0], [0.5, 0.3, 0.4], q());
      const b = box([rng.range(-0.9, 0.9), rng.range(-0.9, 0.9), rng.range(-0.9, 0.9)], [0.3, 0.6, 0.2], q());
      const exact = boxDepth(a, b);
      const found = collide(a, b, 0, set);
      if (exact < 0) {
        expect(found).toBe(0);
        continue;
      }
      if (exact < 0.01) continue;
      hit++;
      expect(found).toBeGreaterThan(0);
      const depth = overlap(a, b, [set.n[0], set.n[1], set.n[2]]);
      // Faces are preferred over edges: 5% plus 1% of the smallest half extent.
      expect(depth).toBeLessThan(exact * 1.12 + 0.005);
      expect(deepest()).toBeLessThan(depth + 1e-3);
      expect(V.dot([set.n[0], set.n[1], set.n[2]], [b.p[0], b.p[1], b.p[2]])).toBeGreaterThan(0);
    }
    expect(hit).toBeGreaterThan(400);
  });
  it('gives four corners for a face on a face and keeps the deepest point', () => {
    const tilt = Q.fromAxisAngle([0, 0, 1], 0.05);
    collide(box([0, 0, 0], [2, 0.5, 2]), box([0, 0.95, 0], [0.5, 0.5, 0.5], tilt), 0.1, set);
    expect(set.count).toBe(4);
    const low = Math.min(...[-1, 1].map((s) => 0.95 + Q.rotate(tilt, [0.5 * s, -0.5, 0])[1]));
    expect(deepest()).toBeCloseTo(0.5 - low, 9);
    const xs = all().map((c) => Math.sign(c.pB[0]));
    expect(xs.filter((s) => s > 0).length).toBe(2);
    // Eight clipped corners are reduced to four that still span the overlap.
    collide(box([0, 0, 0], [0.5, 0.5, 0.5]), box([0, 0.99, 0], [0.5, 0.5, 0.5], Q.fromAxisAngle([0, 1, 0], Math.PI / 4)), 0.1, set);
    expect(set.count).toBe(4);
    const c = all().map((k) => k.pA);
    expect(Math.max(...c.map((p) => V.distance(p, c[0])))).toBeGreaterThan(0.9);
  });
  it('finds a single point for crossed edges', () => {
    const a = box([0, 0, 0], [1, 0.1, 0.1], Q.fromAxisAngle([1, 0, 0], Math.PI / 4));
    const r = 0.1 * Math.SQRT2;
    const q = Q.mul(Q.fromAxisAngle([0, 1, 0], Math.PI / 2), Q.fromAxisAngle([1, 0, 0], Math.PI / 4));
    collide(a, box([0.3, 2 * r - 0.02, 0.2], [1, 0.1, 0.1], q), 0, set);
    expect(set.count).toBe(1);
    expect(set.n[1]).toBeCloseTo(1, 9);
    expect(contact(0).depth).toBeCloseTo(0.02, 9);
    expect(contact(0).pA[0]).toBeCloseTo(0.3, 9);
    expect(contact(0).pA[2]).toBeCloseTo(0, 9);
  });
  it('keeps feature ids while a box slides, turns a little and tilts', () => {
    const ground = box([0, 0, 0], [5, 0.5, 5]);
    const ids = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const wobble = Q.fromRotationVector([1e-4 * Math.sin(i), 0.01 * i, 1e-4 * Math.cos(3 * i)]);
      collide(ground, box([0.02 * i, 0.999, 0], [0.5, 0.5, 0.5], wobble), 0.01, set);
      ids.add(Array.from(set.feature.subarray(0, set.count)).sort((a, b) => a - b).join());
    }
    expect(ids.size).toBe(1);
    expect(new Set([...ids][0].split(',')).size).toBe(4);
  });
  it('keeps feature ids for two aligned boxes of equal size, whose faces compete', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const e = (k: number): number => 1e-5 * Math.sin(i * k);
      collide(
        box([e(1), e(2), e(3)], [0.5, 0.5, 0.5]), box([e(4), 0.998 + e(5), e(6)], [0.5, 0.5, 0.5], Q.fromRotationVector([e(7), e(8), e(9)])), 0.01, set,
      );
      ids.add(Array.from(set.feature.subarray(0, set.count)).sort((a, b) => a - b).join());
    }
    expect(ids.size).toBe(1);
  });
});

describe('capsules', () => {
  it('rests on two points along its side', () => {
    const lying = Q.fromAxisAngle([0, 0, 1], Math.PI / 2);
    for (const floor of [plane(), box([0, -1, 0], [3, 1, 3])]) {
      collide(capsule([0, 0.19, 0], 0.2, 0.5, lying), floor, 0.02, set);
      expect(set.count).toBe(2);
      expect(Math.abs(contact(0).pA[0] - contact(1).pA[0])).toBeCloseTo(1, 6);
      expect(contact(0).depth).toBeCloseTo(0.01, 9);
      expect(contact(0).feature).not.toBe(contact(1).feature);
    }
    collide(capsule([0, 0.39, 0], 0.2, 0.5, lying), capsule([0.3, 0, 0], 0.2, 0.5, lying), 0.02, set);
    expect(set.count).toBe(2);
    expect(Math.abs(contact(0).pA[0] - contact(1).pA[0])).toBeCloseTo(0.7, 6);
  });
  it('stands on one point', () => {
    expect(collide(capsule([0, 0.69, 0], 0.2, 0.5), plane(), 0.02, set)).toBe(1);
    expect(contact(0).depth).toBeCloseTo(0.01, 12);
  });
});

describe('planes', () => {
  it('works for tilted planes', () => {
    const q = Q.fromAxisAngle([0, 0, 1], 0.5);
    const up = Q.rotate(q, [0, 1, 0]);
    collide(sphere(V.scale(up, 0.9), 1), plane([0, 0, 0], q), 0, set);
    expect(contact(0).depth).toBeCloseTo(0.1, 12);
    up.forEach((v, i) => expect(set.n[i]).toBeCloseTo(-v, 12));
    collide(box(V.scale(up, 0.49), [0.5, 0.5, 0.5], q), plane([0, 0, 0], q), 0.05, set);
    expect(set.count).toBe(4);
    for (const c of all()) expect(c.depth).toBeCloseTo(0.01, 12);
  });
  it('ignores a pair of planes', () => {
    expect(collide(plane(), plane(), 1, set)).toBe(0);
  });
});
