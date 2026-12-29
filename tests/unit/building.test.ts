import { describe, expect, it } from 'vitest';
import { LONGEST_ROW, extentOfSolid, placeOn, reach, rowTowards, solidOf, type Solid } from '../../src/app/building.ts';
import { DEFAULT_TOOL_OPTIONS } from '../../src/app/state.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import type { ColliderDesc, Quat, Vec3 } from '../../src/scene/types.ts';
import type { PickHit } from '../../src/sim/types.ts';

const none = quat.identity();
const cube: Solid = { type: 'box', half: [0.25, 0.25, 0.25] };
const collider = (shape: Solid): ColliderDesc => ({ body: 1, shape, pos: [0, 0, 0], rot: none, frictionStatic: 0.5, frictionDynamic: 0.5, group: 1, mask: 1, family: 0 });
const hit = (point: Vec3, normal: Vec3, body: { pos: Vec3; rot: Quat } | null): PickHit => ({
  body: body ? 1 : 0, collider: body ? 0 : 0x40000000, point, normal, distance: 5, dynamic: body !== null,
  local: body ? quat.rotateInv(body.rot, v3.sub(point, body.pos)) : point, rotation: body?.rot ?? none,
});
const close = (a: readonly number[], b: readonly number[]): void => b.forEach((x, i) => expect(a[i], `${a.join()} is not ${b.join()}`).toBeCloseTo(x, 6));

describe('a new piece', () => {
  it('stands on the ground in steps of half its size', () => {
    const { pos, rot } = placeOn(hit([1.07, 0, -0.4], [0, 1, 0], null), null, cube, none);
    close(pos, [1, 0.25, -0.5]);
    close(rot, none);
    close(placeOn(hit([1.07, 0, -0.4], [0, 1, 0], null), null, cube, none, true).pos, [1.07, 0.25, -0.4]);
  });

  it('snaps to the middle, the half and the edges of the piece below, whichever way that one lies', () => {
    const spin = quat.fromAxisAngle([0, 1, 0], 0.4), below = { pos: [3, 0.25, 1] as Vec3, rot: spin };
    const at = (x: number, z: number): Vec3 => v3.add([3, 0.5, 1], quat.rotate(spin, [x, 0, z]));
    for (const [x, z, sx, sz] of [[0.05, -0.03, 0, 0], [0.2, 0.02, 0.25, 0], [-0.24, 0.22, -0.25, 0.25]] as const) {
      const p = placeOn(hit(at(x, z), [0, 1, 0], below), collider(cube), cube, none);
      close(p.pos, v3.add(at(sx, sz), [0, 0.25, 0]));
      close(p.rot, spin);
    }
    // A small piece also goes flush with the edge of a large one.
    const slab: Solid = { type: 'box', half: [0.63, 0.1, 0.4] }, small: Solid = { type: 'box', half: [0.1, 0.1, 0.1] };
    close(placeOn(hit([0.55, 0.2, 0], [0, 1, 0], { pos: [0, 0.1, 0], rot: none }), collider(slab), small, none).pos, [0.53, 0.3, 0]);
  });

  it('stays upright against the side of a block that has fallen over, and touches it', () => {
    const brick: Solid = { type: 'box', half: [0.5, 0.17, 0.25] }, over = quat.fromAxisAngle([0, 0, 1], Math.PI / 2);
    // It lies on its end: its long side is up now, its top looks along -x.
    const p = placeOn(hit([-0.17, 0.52, 0.01], [-1, 0, 0], { pos: [0, 0.5, 0], rot: over }), collider(brick), brick, none);
    close(quat.rotate(p.rot, [0, 1, 0]), [0, 1, 0]);
    expect(p.pos[0]).toBeCloseTo(-0.17 - 0.5, 6);
    expect(p.pos[1]).toBeCloseTo(0.5, 6);
  });

  it('touches round things and turned surfaces without sinking in', () => {
    const n = v3.normalize([1, 2, 0]), turn = quat.fromAxisAngle([1, 1, 0], 0.7), ball: Solid = { type: 'sphere', radius: 0.5 };
    const p = placeOn(hit([0, 1, 0], n, { pos: v3.addScaled([0, 1, 0], n, -0.5), rot: none }), collider(ball), cube, turn);
    close([v3.dot(v3.sub(p.pos, [0, 1, 0]), n)], [reach(cube, p.rot, n)]);
    expect(reach({ type: 'capsule', radius: 0.1, halfLength: 0.3 }, quat.fromAxisAngle([0, 0, 1], Math.PI / 2), [1, 0, 0])).toBeCloseTo(0.4);
  });

  it('is as large as asked, also when it copies another one', () => {
    const o = DEFAULT_TOOL_OPTIONS.spawn;
    for (const shape of ['box', 'brick', 'plank', 'plate', 'sphere', 'capsule'] as const) expect(extentOfSolid(solidOf({ ...o, shape, size: 0.8 }))).toBeCloseTo(0.8);
    const copy = { shape: { type: 'box', half: [0.1, 0.2, 0.4] } as Solid, size: 0.8, density: 1, friction: 1, look: { color: [1, 1, 1] as Vec3 } };
    expect(solidOf({ ...o, copy, size: 1.6 })).toEqual({ type: 'box', half: [0.2, 0.4, 0.8] });
  });
});

describe('a row', () => {
  const eye: Vec3 = [4, 3, 6];
  const towards = (p: Vec3) => ({ origin: eye, direction: v3.normalize(v3.sub(p, eye)) });
  const ground = hit([0, 0, 0], [0, 1, 0], null), first = placeOn(ground, null, cube, none);

  it('runs along the ground to where the pointer is, piece against piece', () => {
    const row = rowTowards(first, cube, ground, null, towards([-1.9, 0.25, 0.05]));
    expect(row).toHaveLength(5);
    row.forEach((p, i) => close(p.pos, [-0.5 * i, 0.25, 0]));
  });

  it('grows into a tower when the pointer goes up, never into the ground', () => {
    const tower = rowTowards(first, cube, ground, null, towards([0, 1.8, 0]));
    expect(tower.map((p) => p.pos[1])).toEqual([0.25, 0.75, 1.25, 1.75].map((y) => expect.closeTo(y, 6)));
    expect(rowTowards(first, cube, ground, null, towards([0, -3, 0]))).toHaveLength(1);
  });

  it('is one piece at the start, and never endless', () => {
    expect(rowTowards(first, cube, ground, null, towards([0.1, 0.25, 0.1]))).toHaveLength(1);
    expect(rowTowards(first, cube, ground, null, towards([900, 0.25, 0]))).toHaveLength(LONGEST_ROW);
  });
});
