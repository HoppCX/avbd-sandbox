import { describe, expect, it } from 'vitest';
import { MOST_VERTICES, convexHull, hullMass, hullOf, hullRecordSize, hullTriangles, packHull, placedHull } from '../../src/math/hull.ts';
import { createRng } from '../../src/math/rng.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import type { Vec3 } from '../../src/scene/types.ts';

const box = (a: number, b: number, c: number): Vec3[] =>
  Array.from({ length: 8 }, (_, i): Vec3 => [i & 1 ? a : -a, i & 2 ? b : -b, i & 4 ? c : -c]);

function sound(points: readonly Vec3[]): void {
  const h = convexHull(points);
  expect(h.vertices.length - h.edges.length + h.faces.length).toBe(2);
  const size = Math.max(...h.vertices.map((p) => v3.length(p)));
  for (const f of h.faces) {
    for (const p of points) expect(v3.dot(f.normal, p) - f.offset).toBeLessThan(2e-4 * size);
    f.loop.forEach((i, k) => {
      const a = h.vertices[i]!, b = h.vertices[f.loop[(k + 1) % f.loop.length]!]!, c = h.vertices[f.loop[(k + 2) % f.loop.length]!]!;
      expect(v3.dot(v3.cross(v3.sub(b, a), v3.sub(c, b)), f.normal)).toBeGreaterThan(0);
    });
  }
}

describe('convex hulls', () => {
  it('finds the six faces of a box, whatever else lies in it', () => {
    const h = convexHull([...box(1, 2, 3), [0, 0, 0], [1, 0, 0], [1, 2, 0], [0.5, 2, 1]]);
    expect([h.vertices.length, h.edges.length, h.faces.length]).toEqual([8, 12, 6]);
    expect(h.faces.every((f) => f.loop.length === 4)).toBe(true);
    sound(box(1, 2, 3));
  });

  it('closes around points at random, on spheres and in grids', () => {
    const rng = createRng(5);
    for (let round = 0; round < 60; round++) {
      const n = 4 + rng.int(21), scale = 10 ** rng.range(-2, 1);
      sound(Array.from({ length: n }, (): Vec3 => {
        const p: Vec3 = [rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)];
        return v3.scale(round % 3 === 0 ? v3.normalize(p) : round % 3 === 1 ? p : p.map((x) => Math.round(x * 2) / 2) as Vec3, scale);
      }).concat(box(scale / 9, scale / 9, scale / 9)));
    }
  });

  it('knows volume and inertia of a turned and shifted box', () => {
    const q = quat.normalize([0.3, -0.2, 0.5, 0.8]), m = hullMass(convexHull(box(1, 2, 3).map((p) => v3.add(quat.rotate(q, p), [4, 5, 6]))));
    expect(m.volume).toBeCloseTo(48, 9);
    m.centroid.forEach((x, i) => expect(x).toBeCloseTo([4, 5, 6][i]!, 9));
    const { shape, pos, rot } = placedHull(box(1, 2, 3).map((p) => v3.add(quat.rotate(q, p), [4, 5, 6])));
    const own = hullMass(hullOf(shape.points));
    expect([own.tensor[0], own.tensor[4], own.tensor[8]].sort((a, b) => a - b).map((x) => x / 16)).toEqual([5, 10, 13].map((x) => expect.closeTo(x, 8)));
    expect(Math.abs(own.tensor[1]) + Math.abs(own.tensor[2]) + Math.abs(own.tensor[5])).toBeLessThan(1e-9);
    // The frame leads back to where the points were.
    for (const p of shape.points) {
      const local = quat.rotateInv(q, v3.sub(v3.add(pos, quat.rotate(rot, p)), [4, 5, 6]));
      expect(local.map(Math.abs).sort((a, b) => a - b)).toEqual([1, 2, 3].map((x) => expect.closeTo(x, 8)));
    }
  });

  it('refuses what has no volume or too many corners', () => {
    expect(() => convexHull([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [2, 3, 0]])).toThrow(/no volume/);
    expect(() => convexHull(Array.from({ length: MOST_VERTICES + 8 }, (_, i): Vec3 => {
      const y = 1 - (2 * i + 1) / (MOST_VERTICES + 8), a = i * 2.4, r = Math.sqrt(1 - y * y);
      return [r * Math.cos(a), y, r * Math.sin(a)];
    }))).toThrow(/vertices/);
  });

  it('packs a record from which every face can be walked around', () => {
    const h = convexHull(box(1, 1, 1)), size = hullRecordSize(h), out = new Float32Array(4 * size + 8);
    packHull(out, 4, h);
    expect(out.slice(0, 8)).toEqual(new Float32Array([0, 0, 0, 0, 8, 6, 12, 12]));
    expect(out.slice(-4)).toEqual(new Float32Array(4));
    const v = (i: number): Float32Array => out.subarray(4 + 4 * i, 8 + 4 * i), triangles = 1 + 8 + 12 + 12;
    h.faces.forEach((f, i) => {
      const [first, count] = v(1 + 8 + 2 * i + 1);
      const loop = [v(triangles + first!)[0], ...Array.from({ length: count! }, (_, k) => v(triangles + first! + k)[1]), v(triangles + first! + count! - 1)[2]];
      expect(loop).toEqual(f.loop);
    });
    expect(hullTriangles(h)).toBe(12);
  });
});
