// The mass that hangs on a link, against cases that can be worked out by hand and against the forces of the solver itself.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { Vec3 } from '../../src/scene/types.ts';
import { carriedMass, loadPath, type Link } from '../../src/sim/carried-mass.ts';

/** Masses in kg, 0 for a fixed body. */
const carried = (masses: number[], links: (readonly [number, number] | null)[]): number[] =>
  [...carriedMass(masses.map((m) => (m > 0 ? 1 / m : 0)), links.map((l): Link | null => l && { bodyA: l[0], bodyB: l[1] }))];
const close = (a: number[], b: number[]): void => {
  expect(a).toHaveLength(b.length);
  a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, 9));
};

describe('carried mass', () => {
  it('counts everything below a link of a hanging chain, whichever way the links point', () => {
    close(carried([0, 1, 1, 1, 100], [[0, 1], [2, 1], [2, 3], [4, 3]]), [103, 102, 101, 100]);
  });
  it('is the reduced mass of two free bodies', () => {
    close(carried([2, 6], [[0, 1]]), [1.5]);
    close(carried([1, 1e6], [[0, 1]]), [1e6 / (1e6 + 1)]);
  });
  it('starts at the heaviest body of a free island: the rest of the island is on the other side', () => {
    close(carried([1, 1, 10], [[0, 1], [1, 2]]), [11 / 12, 20 / 12]);
  });
  it('halves the load between two supports, and the link in the middle holds them together', () => {
    // 0 and 5 are fixed: 0-1-2-3-4-5, each 2 kg. Bodies 2 and 3 are equally far from their supports.
    close(carried([0, 2, 2, 2, 2, 0], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5]]), [4, 2, 1, 2, 4]);
  });
  it('shares a load among parallel links', () => {
    close(carried([0, 0, 0, 0, 8], [[0, 4], [1, 4], [2, 4], [3, 4]]), [2, 2, 2, 2]);
    close(carried([0, 6], [[0, 1], [0, 1], [1, 0]]), [2, 2, 2]);
  });
  it('does not carry a load through a fixed body', () => {
    close(carried([0, 1, 0, 50], [[0, 1], [1, 2], [2, 3]]), [0.5, 0.5, 50]);
  });
  it('gives nothing to missing links and to links between fixed bodies, and lets what is cut off fall on its own', () => {
    close(carried([0, 0, 1], [[0, 1], null, [1, 2]]), [0, 0, 1]);
    close(carried([0, 1, 1, 1], [[0, 1], null, [2, 3]]), [1, 0, 0.5]);
    expect(carried([1, 2], [])).toEqual([]);
  });
  it('handles many islands and long chains', () => {
    const n = 20_000, masses = [0, ...Array.from({ length: n }, () => 1)];
    const chain = carried(masses, Array.from({ length: n }, (_, i) => [i, i + 1] as const));
    expect(chain[0]).toBeCloseTo(n, 6);
    expect(chain[n - 1]).toBe(1);
    const pairs = carried(Array.from({ length: n }, () => 2), Array.from({ length: n / 2 }, (_, i) => [2 * i, 2 * i + 1] as const));
    expect(pairs.every((m) => m === 1)).toBe(true);
  });
  it('leaves springs out of the load path, and whatever is gone', () => {
    const link = { bodyA: 0, bodyB: 1 };
    const path = loadPath([link, link], [{ ...link, mode: 'spring' }, { ...link, mode: 'rope' }, { ...link, mode: 'rod' }], { joint: (i) => i === 1, spring: (i) => i === 2 });
    expect(path.map((l) => l !== null)).toEqual([true, false, false, true, false]);
  });
  it('predicts the force on every joint of a loaded mobile at rest', () => {
    const b = new SceneBuilder();
    const bar = b.box([0.5, 0.02, 0.02], { at: [0, 2, 0], mass: 2 });
    b.ball(b.anchorBody(), bar, [0, 2, 0]);
    const at: Vec3[] = [[-0.5, 2, 0], [0.5, 2, 0]];
    for (const [x, y] of at) b.ball(bar, b.sphere(0.1, { at: [x!, y! - 0.4, 0], mass: 30 }), [x!, y!, 0]);
    const w = new CpuWorld(b.build(), { angularDamping: 2 }, { order: 'color' });
    for (let i = 0; i < 240; i++) w.step();
    const force = [0, 0, 0];
    w.visitRows((r) => { if (r.kind === 'joint' && r.row < 3) force[r.index] = Math.hypot(force[r.index]!, r.lambda); });
    [62, 30, 30].forEach((m, i) => expect(force[i]! / 9.81).toBeCloseTo(m, 1));
    close(carried([0, 2, 30, 30], [[0, 1], [1, 2], [1, 3]]), [62, 30, 30]);
  });
});
