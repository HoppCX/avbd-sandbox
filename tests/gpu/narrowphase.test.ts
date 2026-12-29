import { describe, expect, test } from 'vitest';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import type { Quat, Shape, Vec3 } from '../../src/scene/types.ts';
import { PLANE_BIT, touch, type ManifoldOut, type Solid } from './narrowphaseBench.ts';

// Hand-worked cases, one shape pair at a time.

const turn = (axis: Vec3, degrees: number): Quat => quat.fromAxisAngle(axis, (degrees * Math.PI) / 180);
const X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1];
const sphere = (radius: number): Shape => ({ type: 'sphere', radius });
const capsule = (radius: number, halfLength: number): Shape => ({ type: 'capsule', radius, halfLength });
const box = (x: number, y = x, z = x): Shape => ({ type: 'box', half: [x, y, z] });
const plane: Solid = { shape: { type: 'plane' }, pos: [0, 0, 0] };

function near(actual: Vec3, expected: Vec3, tolerance = 1e-4): void {
  expect(v3.distance(actual, expected), `${actual} vs ${expected}`).toBeLessThan(tolerance);
}
function found(m: ManifoldOut | undefined): ManifoldOut {
  if (!m) throw new Error('no manifold');
  return m;
}
/** Runs a pair both ways round. The mirrored result must be the same contacts with the roles exchanged. */
async function both(a: Solid, b: Solid, check: (m: ManifoldOut) => void, margin = 0.02): Promise<void> {
  const m = found(await touch(a, b, { margin }));
  check(m);
  const mirrored = found(await touch(b, a, { margin }));
  check({
    ...mirrored, n: v3.neg(mirrored.n),
    contacts: mirrored.contacts.map((c) => ({ ...c, pA: c.pB, pB: c.pA, rA: c.rB, rB: c.rA })),
  });
}
const sorted = (values: number[]): number[] => values.toSorted((x, y) => x - y);

describe('round shapes', () => {
  test('sphere and sphere', () => both(
    { shape: sphere(0.5), pos: [10, 2, -3] }, { shape: sphere(0.25), pos: [10, 2.7, -3] },
    (m) => {
      near(m.n, Y);
      expect(m.contacts).toHaveLength(1);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.05, 5);
      near(m.contacts[0]!.pA, [10, 2.5, -3]);
      near(m.contacts[0]!.pB, [10, 2.45, -3]);
    }));

  test('a gap inside the margin gives a contact with negative C, a larger one gives none', async () => {
    const at = (gap: number): [Solid, Solid] => [{ shape: sphere(0.5), pos: [0, 0, 0] }, { shape: sphere(0.5), pos: [1 + gap, 0, 0] }];
    expect(found(await touch(...at(0.03), { margin: 0.02 })).contacts[0]!.c0[0]).toBeCloseTo(-0.03 - 0.002, 5);
    expect(await touch(...at(0.041), { margin: 0.02 })).toBeUndefined();
  });

  test('coincident spheres still separate', async () => {
    const m = found(await touch({ shape: sphere(0.5), pos: [1, 1, 1] }, { shape: sphere(0.5), pos: [1, 1, 1] }));
    expect(m.contacts[0]!.depth).toBeCloseTo(1, 5);
  });

  test('sphere on the side and on the cap of a capsule', async () => {
    const pill: Solid = { shape: capsule(0.2, 0.5), pos: [0, 0, 0], rot: turn(Z, 90) };
    await both({ shape: sphere(0.3), pos: [0.3, 0.45, 0] }, pill, (m) => {
      near(m.n, [0, -1, 0]);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.05, 5);
      near(m.contacts[0]!.pB, [0.3, 0.2, 0]);
    });
    await both({ shape: sphere(0.3), pos: [0.95, 0, 0] }, pill, (m) => {
      near(m.n, [-1, 0, 0]);
      near(m.contacts[0]!.pB, [0.7, 0, 0]);
    });
  });

  test('crossed capsules touch once, parallel ones twice', async () => {
    const lower: Solid = { shape: capsule(0.1, 1), pos: [0, 0, 0], rot: turn(Z, 90) };
    await both(lower, { shape: capsule(0.1, 1), pos: [0.4, 0.19, 0], rot: turn(X, 90) }, (m) => {
      near(m.n, Y);
      expect(m.contacts).toHaveLength(1);
      near(m.contacts[0]!.pA, [0.4, 0.1, 0]);
    });
    // Offset along the axis by 0.5, so the overlap runs from -0.5 to 1. The other one also points the opposite way.
    await both(lower, { shape: capsule(0.1, 1), pos: [0.5, 0.19, 0], rot: turn(Z, -90) }, (m) => {
      near(m.n, Y);
      expect(m.contacts).toHaveLength(2);
      expect(sorted(m.contacts.map((c) => c.pA[0]))[0]).toBeCloseTo(-0.5, 4);
      expect(sorted(m.contacts.map((c) => c.pA[0]))[1]).toBeCloseTo(1, 4);
      for (const c of m.contacts) expect(c.depth).toBeCloseTo(0.01, 4);
    });
    // End to end is a single cap-to-cap contact.
    await both(lower, { shape: capsule(0.1, 1), pos: [2.15, 0, 0], rot: turn(Z, 90) }, (m) => {
      near(m.n, X);
      expect(m.contacts).toHaveLength(1);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.05, 4);
    });
  });

  test('capsules crossed by a few degrees touch in the middle, where neither end reaches', () => both(
    { shape: capsule(0.05, 1), pos: [0, 0, 0], rot: turn(Z, 90) }, { shape: capsule(0.05, 1), pos: [0, 0.09, 0], rot: quat.mul(turn(Y, 5), turn(Z, 90)) },
    (m) => {
      near(m.n, Y);
      expect(m.contacts).toHaveLength(1);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.01, 4);
      near(m.contacts[0]!.pA, [0, 0.05, 0]);
    }, 0.01));

  test('capsules whose axes intersect are pushed apart across both axes', () => both(
    { shape: capsule(0.1, 1), pos: [0, 0, 0], rot: turn(Z, 90) }, { shape: capsule(0.1, 1), pos: [0, 0, 0], rot: turn(X, 90) },
    (m) => {
      expect(Math.abs(m.n[1])).toBeCloseTo(1, 4);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.2, 4);
    }));
});

describe('round shapes against a box', () => {
  const crate: Solid = { shape: box(0.5), pos: [5, 0, 0] };

  test('sphere over a face, an edge and a corner', async () => {
    await both(crate, { shape: sphere(0.2), pos: [5.1, 0.65, 0.2] }, (m) => {
      near(m.n, Y);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.05, 4);
      near(m.contacts[0]!.pA, [5.1, 0.5, 0.2]);
    });
    await both(crate, { shape: sphere(0.2), pos: [5.6, 0.6, 0] }, (m) => {
      near(m.n, v3.normalize([1, 1, 0]));
      near(m.contacts[0]!.pA, [5.5, 0.5, 0]);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.2 - Math.hypot(0.1, 0.1), 4);
    });
    await both(crate, { shape: sphere(0.2), pos: [5.6, 0.6, -0.6] }, (m) => {
      near(m.n, v3.normalize([1, 1, -1]));
      near(m.contacts[0]!.pA, [5.5, 0.5, -0.5]);
    });
  });

  test('a sphere centred inside leaves through the nearest face', () => both(crate, { shape: sphere(0.2), pos: [4.6, 0.1, 0] }, (m) => {
    near(m.n, [-1, 0, 0]);
    expect(m.contacts[0]!.depth).toBeCloseTo(0.3, 4);
    near(m.contacts[0]!.pA, [4.5, 0.1, 0]);
  }));

  test('a lying capsule rests on two points, clipped to the face', async () => {
    await both(crate, { shape: capsule(0.1, 0.3), pos: [5, 0.59, 0], rot: turn(Z, 90) }, (m) => {
      near(m.n, Y);
      expect(sorted(m.contacts.map((c) => c.pA[0] - 5)).map((x) => Math.round(x * 1e4) / 1e4)).toEqual([-0.3, 0.3]);
      for (const c of m.contacts) expect(c.depth).toBeCloseTo(0.01, 4);
    });
    await both(crate, { shape: capsule(0.1, 0.6), pos: [5.4, 0.59, 0], rot: turn(Z, 90) }, (m) => {
      expect(sorted(m.contacts.map((c) => c.pA[0] - 5)).map((x) => Math.round(x * 1e4) / 1e4)).toEqual([-0.2, 0.5]);
    });
  });

  test('a standing capsule touches once', () => both(crate, { shape: capsule(0.1, 0.4), pos: [5, 0.98, 0] }, (m) => {
    near(m.n, Y);
    expect(m.contacts).toHaveLength(1);
    expect(m.contacts[0]!.depth).toBeCloseTo(0.02, 4);
  }));

  test('a capsule lying across a box edge', () => {
    // Axis in the plane x + y = const, crossing the edge at right angles to it.
    const away = v3.normalize([1, 1, 0]);
    const centre = v3.add([5.5, 0.5, 0], v3.scale(away, 0.08));
    return both(crate, { shape: capsule(0.1, 0.5), pos: centre, rot: turn(Z, 45) }, (m) => {
      near(m.n, away);
      expect(m.contacts).toHaveLength(1);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.02, 4);
      near(m.contacts[0]!.pA, [5.5, 0.5, 0]);
    });
  });

  test('the segment itself inside the box: shallow through a face, stabbing, and across an edge', async () => {
    await both(crate, { shape: capsule(0.1, 0.3), pos: [5, 0.45, 0], rot: turn(Z, 90) }, (m) => {
      near(m.n, Y);
      expect(m.contacts).toHaveLength(2);
      for (const c of m.contacts) expect(c.depth).toBeCloseTo(0.15, 4);
    });
    await both(crate, { shape: capsule(0.1, 0.4), pos: [5, 0.8, 0] }, (m) => {
      near(m.n, Y);
      expect(m.contacts).toHaveLength(1);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.2, 4);
    });
    const away = v3.normalize([1, 1, 0]);
    await both(crate, { shape: capsule(0.1, 0.6), pos: v3.add([5.5, 0.5, 0], v3.scale(away, -0.05)), rot: turn(Z, 45) }, (m) => {
      near(m.n, away);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.15, 4);
    });
  });
});

describe('box and box', () => {
  test('a resting box has four contacts at its corners, whichever is A', () => both(
    { shape: box(2, 0.5, 2), pos: [0, 0, 0] }, { shape: box(0.5), pos: [0.3, 0.99, -0.2], rot: turn(Y, 20) },
    (m) => {
      near(m.n, Y);
      expect(m.contacts).toHaveLength(4);
      for (const c of m.contacts) {
        expect(c.depth).toBeCloseTo(0.01, 5);
        expect(Math.hypot(c.pB[0] - 0.3, c.pB[2] + 0.2)).toBeCloseTo(Math.SQRT1_2, 4);
      }
    }));

  test('identical boxes stacked flush use the four shared corners', async () => {
    const m = found(await touch({ shape: box(0.5), pos: [0, 0, 0] }, { shape: box(0.5), pos: [0, 0.999, 0] }));
    expect(m.contacts).toHaveLength(4);
    expect(new Set(m.contacts.map((c) => `${Math.sign(c.pA[0])}${Math.sign(c.pA[2])}`)).size).toBe(4);
    for (const c of m.contacts) near([Math.abs(c.pA[0]), c.pA[1], Math.abs(c.pA[2])], [0.5, 0.5, 0.5], 3e-4);
  });

  test('an eight-sided overlap is reduced to four points that span most of it', async () => {
    const m = found(await touch({ shape: box(0.5), pos: [0, 0, 0] }, { shape: box(0.5), pos: [0, 0.99, 0], rot: turn(Y, 45) }));
    expect(m.contacts).toHaveLength(4);
    const p = m.contacts.map((c) => [c.pA[0], c.pA[2]] as const).toSorted((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));
    const area = 0.5 * Math.abs(p.reduce((sum, a, i) => { const b = p[(i + 1) % 4]!; return sum + a[0] * b[1] - a[1] * b[0]; }, 0));
    // The octagon has area 0.828; its best inscribed quadrilateral 0.586.
    expect(area).toBeGreaterThan(0.55);
  });

  test('tilted overlap keeps the deepest corner', async () => {
    const rot = quat.mul(turn(X, 3), turn(Y, 40));
    const m = found(await touch({ shape: box(0.5), pos: [0, 0, 0] }, { shape: box(0.5), pos: [0.05, 0.98, 0], rot }, { margin: 0.05 }));
    expect(m.contacts.length).toBe(4);
    const depths = sorted(m.contacts.map((c) => c.depth));
    expect(depths[3]! - depths[0]!).toBeGreaterThan(0.02);
  });

  test('a box standing on its edge has two contacts, on its corner one', async () => {
    const floor: Solid = { shape: box(3, 0.5, 3), pos: [0, 0, 0] };
    await both(floor, { shape: box(0.5), pos: [0, 0.5 + Math.SQRT1_2 - 0.01, 0], rot: turn(Z, 45) }, (m) => {
      near(m.n, Y);
      expect(m.contacts).toHaveLength(2);
      expect(Math.abs(m.contacts[0]!.pB[2] - m.contacts[1]!.pB[2])).toBeCloseTo(1, 4);
    });
    const rot = quat.fromTo([1, 1, 1], [0, -1, 0]);
    await both(floor, { shape: box(0.5), pos: [0, 0.5 + 0.5 * Math.sqrt(3) - 0.01, 0], rot }, (m) => {
      near(m.n, Y);
      expect(m.contacts).toHaveLength(1);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.01, 4);
    });
  });

  test('crossed edges give one edge contact between the faces', async () => {
    // Two boxes, each standing on an edge; the two ridges cross at right angles.
    const ridge = 0.5 * Math.SQRT2;
    await both({ shape: box(0.5), pos: [0, 0, 0], rot: turn(Z, 45) }, { shape: box(0.5), pos: [0.1, 2 * ridge - 0.02, 0.2], rot: turn(X, 45) }, (m) => {
      near(m.n, Y);
      expect(m.contacts).toHaveLength(1);
      expect(m.contacts[0]!.depth).toBeCloseTo(0.02, 4);
      near(m.contacts[0]!.pA, [0, ridge, 0.2]);
    });
  });

  test('a box dropping past a ledge with room to spare is not caught by it', async () => {
    // 5 mm of clearance sideways, 0.2 m above: the generous margin sees the ledge, but there is nothing to land on.
    expect(await touch({ shape: box(0.5), pos: [0, 0, 0] }, { shape: box(0.5), pos: [1.005, 1.2, 0] }, { margin: 0.2 })).toBeUndefined();
  });
});

describe('planes', () => {
  test('sphere, capsule, offset colliders', async () => {
    const ball = found(await touch({ shape: sphere(0.5), pos: [3, 0.49, 1] }, plane));
    near(ball.n, [0, -1, 0]);
    expect(ball.colliderB).toBe(PLANE_BIT);
    expect(ball.contacts[0]!.depth).toBeCloseTo(0.01, 5);
    near(ball.contacts[0]!.pB, [3, 0, 1]);
    const lying = found(await touch({ shape: capsule(0.1, 0.5), pos: [0, 0.09, 0], rot: turn(Z, 90) }, plane));
    expect(lying.contacts).toHaveLength(2);
    const standing = found(await touch({ shape: capsule(0.1, 0.5), pos: [0, 0.59, 0] }, plane));
    expect(standing.contacts).toHaveLength(1);
    const arm = found(await touch({ shape: sphere(0.1), localPos: [1, 0, 0], pos: [0, 1, 0], rot: turn(Z, -90) }, { ...plane, pos: [0, -0.08, 0] }));
    near(arm.contacts[0]!.rA, [0, -1.1, 0]);
    expect(arm.contacts[0]!.depth).toBeCloseTo(0.02, 5);
  });

  test('box flat, on an edge, on a corner, and small inside a wide margin', async () => {
    const flat = found(await touch({ shape: box(0.5, 0.2, 0.4), pos: [0, 0.19, 0] }, plane));
    expect(sorted(flat.contacts.map((c) => c.feature))).toEqual([0, 1, 4, 5]);
    const edge = found(await touch({ shape: box(0.5), pos: [0, Math.SQRT1_2 - 0.01, 0], rot: turn(Z, 45) }, plane));
    expect(edge.contacts).toHaveLength(2);
    const corner = found(await touch({ shape: box(0.5), pos: [0, 0.5 * Math.sqrt(3) - 0.01, 0], rot: quat.fromTo([1, 1, 1], [0, -1, 0]) }, plane));
    expect(corner.contacts).toHaveLength(1);
    const pebble = found(await touch({ shape: box(0.05), pos: [0, 0.05, 0], rot: turn(Z, 5) }, plane, { margin: 0.5 }));
    expect(pebble.contacts).toHaveLength(4);
    // All eight corners are in reach. The four chosen are the bottom ones, not two of them twice over.
    for (const c of pebble.contacts) expect(c.pB[1]).toBeCloseTo(0, 5);
    expect(sorted(pebble.contacts.map((c) => c.feature))).toEqual([0, 1, 4, 5]);
  });

  test('a tilted, displaced plane', async () => {
    const rot = turn(Z, 30);
    const up = quat.rotate(rot, Y);
    const m = found(await touch({ shape: sphere(0.5), pos: v3.add([4, 1, 0], v3.scale(up, 0.48)) }, { shape: { type: 'plane' }, pos: [4, 0, 0], localPos: [0, 1, 0], localRot: rot }));
    expect(m).toBeDefined();
    near(m.n, v3.neg(up));
    expect(m.contacts[0]!.depth).toBeCloseTo(0.02, 4);
  });
});
