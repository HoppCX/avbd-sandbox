import { describe, expect, it } from 'vitest';
import { Gizmos } from '../../src/app/gizmos.ts';
import { Marks } from '../../src/app/marks.ts';
import * as v3 from '../../src/math/vec.ts';
import type { Vec3 } from '../../src/scene/types.ts';

const INK: Vec3 = [0.1, 0.2, 0.3], AT: Vec3 = [1, 0, 2];

/** Radius of the ring that is drawn after so many frames, or null when there is none. */
function radii(marks: Marks, frames: number): (number | null)[] {
  return Array.from({ length: frames }, () => {
    const gizmos = new Gizmos();
    marks.draw(gizmos, 1 / 60, INK);
    const [line] = gizmos.lines;
    return line ? v3.distance([line.a[0], 0, line.a[2]], AT) : null;
  });
}

describe('marks of the tools', () => {
  it('a blast drives a ring out to where it reaches, and is gone within a second', () => {
    const marks = new Marks(() => false);
    marks.add({ kind: 'blast', at: AT, radius: 4 });
    const seen = radii(marks, 60), shown = seen.filter((r) => r !== null);
    expect(shown[0]).toBeCloseTo(0.4, 5);
    expect(shown.at(-1)).toBeGreaterThan(3.9);
    for (let i = 1; i < shown.length; i++) expect(shown[i]!).toBeGreaterThan(shown[i - 1]!);
    expect(seen.at(-1)).toBeNull();
  });

  it('only fade for those who want less motion', () => {
    const marks = new Marks(() => true);
    marks.add({ kind: 'blast', at: AT, radius: 4 });
    for (const r of radii(marks, 20)) expect(r).toBeCloseTo(4, 5);
  });

  it('lie on the surface, and a hold leaves none', () => {
    const marks = new Marks(() => false), gizmos = new Gizmos();
    marks.add({ kind: 'grab', at: AT, radius: 1 });
    marks.draw(gizmos, 0, INK);
    expect(gizmos.lines).toEqual([]);
    marks.add({ kind: 'spawn', at: AT, normal: [1, 0, 0], radius: 1 });
    marks.draw(gizmos, 0, INK);
    for (const { a } of gizmos.lines) expect(a[0]).toBeCloseTo(1.01, 5);
  });
});
