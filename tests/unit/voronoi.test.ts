// Pieces have to fill the solid they were cut from, exactly once, and every one has to be a hull that the solver takes.
import { describe, expect, it } from 'vitest';
import { convexHull, hullMass, MOST_VERTICES } from '../../src/math/hull.ts';
import { createRng } from '../../src/math/rng.ts';
import * as v3 from '../../src/math/vec.ts';
import type { ReadonlyVec3, Vec3 } from '../../src/math/vec.ts';
import { blockMass, blockOf, clip, fewCorners, fullness, pieceHull, scatter, shatter, shell, type Block, type Fracture } from '../../src/math/voronoi.ts';

const box = ([x, y, z]: Vec3): Vec3[] => [-x, x].flatMap((a) => [-y, y].flatMap((b) => [-z, z].map((c): Vec3 => [a, b, c])));
const inBox = (half: Vec3) => (rng: ReturnType<typeof createRng>): Vec3 => half.map((h) => rng.range(-h, h)) as Vec3;
const total = (f: Fracture): number => f.pieces.reduce((sum, p) => sum + p.volume, 0);

/** Every edge of a block belongs to two faces that run along it in opposite directions, if corners are matched by place. */
function closed({ faces }: Block): boolean {
  let sum: Vec3 = [0, 0, 0], size = 0;
  for (const f of faces) for (let k = 1; k + 1 < f.length; k++) { const n = v3.cross(v3.sub(f[k]!, f[0]!), v3.sub(f[k + 1]!, f[0]!)); sum = v3.add(sum, n); size += v3.length(n); }
  return v3.length(sum) < 1e-6 * size;
}

describe('cutting', () => {
  it('halves a cube, and leaves it whole or takes it away when the plane misses', () => {
    const cube = blockOf(box([1, 1, 1]));
    expect(blockMass(cube).volume).toBeCloseTo(8, 9);
    const half = clip(cube, [0, 1, 0], 0, 7)!;
    expect(blockMass(half).volume).toBeCloseTo(4, 9);
    expect(half.beyond.filter((j) => j === 7)).toHaveLength(1);
    expect(clip(cube, [0, 1, 0], 1)).toBe(cube);
    expect(clip(cube, [0, 1, 0], -1)).toBeNull();
    // Through four corners, and past one.
    const d = Math.SQRT1_2, s = 1 / Math.sqrt(3);
    expect(blockMass(clip(cube, [d, d, 0], 0)!).volume).toBeCloseTo(4, 9);
    expect(blockMass(clip(cube, [s, s, s], 2 * s)!).volume).toBeCloseTo(8 - 1 / 6, 9);
  });

  it('knows what a crack between two seeds is like', () => {
    const { pieces, bonds } = shatter([blockOf(box([1, 0.5, 0.25]))], [[-0.5, 0, 0], [0.5, 0, 0]]);
    expect(pieces.map((p) => p.volume)).toEqual([expect.closeTo(0.5, 9), expect.closeTo(0.5, 9)]);
    expect(bonds).toEqual([{ a: 0, b: 1, area: expect.closeTo(0.5, 9), centre: [expect.closeTo(0, 9), expect.closeTo(0, 9), expect.closeTo(0, 9)], spread: expect.any(Number) }]);
  });

  it.each([1, 2, 3, 4])('fills a block with cells, whatever the seeds (%i)', (n) => {
    const half: Vec3 = [1, 0.7, 0.4], seeds = scatter(createRng(n), 60, inBox(half)), f = shatter([blockOf(box(half))], seeds);
    expect(total(f)).toBeCloseTo(8 * 0.28, 8);
    const centre = f.pieces.reduce<Vec3>((sum, p) => v3.addScaled(sum, p.centroid, p.volume), [0, 0, 0]);
    expect(v3.length(centre)).toBeLessThan(1e-8);
    f.pieces.forEach((p, i) => {
      expect(closed(p.parts[0]!.block)).toBe(true);
      const hull = convexHull(pieceHull(p));
      expect(hull.vertices.length).toBeLessThanOrEqual(MOST_VERTICES);
      expect(hullMass(hull).volume / p.volume).toBeCloseTo(1, 2);
      // Nobody else is nearer to a corner.
      for (const q of hull.vertices) expect(v3.distance(q, seeds[i]!)).toBeLessThan(Math.min(...seeds.map((s) => v3.distance(q, s))) + 1e-6);
    });
    for (const { a, b, centre: c } of f.bonds) expect(v3.distance(c, seeds[a]!)).toBeCloseTo(v3.distance(c, seeds[b]!), 6);
  });

  it('gives slivers to their neighbours', () => {
    const seeds: Vec3[] = [[-0.5, 0, 0], [0.5, 0, 0], [0.98, 0.98, 0.98], [0.999, 0.999, 0.999]], block = blockOf(box([1, 1, 1]));
    const f = shatter([block], seeds, 0.02);
    expect(f.seeds.length).toBeLessThan(4);
    expect(Math.min(...f.pieces.map((p) => p.volume))).toBeGreaterThan(0.02);
    expect(total(f)).toBeCloseTo(8, 8);
  });

  it('rounds off a hull with too many corners and hardly changes it', () => {
    const rng = createRng(5), round = Array.from({ length: 70 }, (): Vec3 => v3.normalize([rng.gauss(), rng.gauss(), rng.gauss()]));
    const few = fewCorners(round), volume = (p: readonly ReadonlyVec3[]): number => hullMass(convexHull(p, Infinity)).volume;
    expect(few.length).toBeLessThanOrEqual(MOST_VERTICES);
    expect(volume(few) / volume(round)).toBeGreaterThan(0.85);
  });
});

describe('a shell', () => {
  const rings = [0, 0.2, 0.4, 0.6].map((y) => ({ outer: [0.5, y] as [number, number], inner: [0.44, y] as [number, number] })), blocks = shell(rings, 24);
  it('is closed and as large as the pipe it stands for', () => {
    expect(blocks).toHaveLength(72);
    const area = 24 / 2 * Math.sin(2 * Math.PI / 24) * (0.5 ** 2 - 0.44 ** 2);
    expect(blocks.reduce((sum, b) => sum + blockMass(b).volume, 0)).toBeCloseTo(area * 0.6, 9);
    for (const b of blocks) { expect(closed(b)).toBe(true); expect(blockMass(b).volume).toBeCloseTo(hullMass(convexHull(b.faces.flat())).volume, 9); }
  });
  it('breaks into curved sherds that keep out of each other', () => {
    const on = (rng: ReturnType<typeof createRng>): Vec3 => { const a = rng.range(0, 2 * Math.PI); return [0.47 * Math.sin(a), rng.range(0, 0.6), 0.47 * Math.cos(a)]; };
    const seeds = scatter(createRng(2), 40, on), f = shatter(blocks, seeds);
    expect(f.pieces).toHaveLength(40);
    expect(total(f)).toBeCloseTo(blocks.reduce((sum, b) => sum + blockMass(b).volume, 0), 9);
    // Each crack runs through the wall, so all of them together are as long as their area over its thickness.
    expect(f.bonds.length).toBeGreaterThan(80);
    for (const p of f.pieces) { expect(fullness(p)).toBeGreaterThan(0.999); expect(fullness(p)).toBeLessThan(1.6); }
    for (const { a, b } of f.bonds) {
      const normal = v3.normalize(v3.sub(seeds[b]!, seeds[a]!)), middle = v3.dot(normal, v3.lerp(seeds[a]!, seeds[b]!, 0.5));
      expect(Math.max(...pieceHull(f.pieces[a]!).map((p) => v3.dot(normal, p)))).toBeLessThan(middle + 1e-6);
      expect(Math.min(...pieceHull(f.pieces[b]!).map((p) => v3.dot(normal, p)))).toBeGreaterThan(middle - 1e-6);
    }
  });
});
