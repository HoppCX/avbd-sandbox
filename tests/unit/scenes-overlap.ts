// Finds the deepest initial interpenetration of a scene, over the same collider pairs the solver would test.
import { ContactSet, SOLID_BOX, SOLID_CAPSULE, SOLID_CYLINDER, SOLID_HULL, SOLID_PLANE, SOLID_SPHERE, collide, type Solid } from '../../src/cpu/collide.ts';
import { hullOf, hullReach } from '../../src/math/hull.ts';
import * as mat3 from '../../src/math/mat3.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import type { ColliderDesc, SceneDesc } from '../../src/scene/types.ts';

const KIND = { box: SOLID_BOX, sphere: SOLID_SPHERE, capsule: SOLID_CAPSULE, plane: SOLID_PLANE, cylinder: SOLID_CYLINDER, hull: SOLID_HULL } as const;

interface Placed extends Solid {
  desc: ColliderDesc;
  lo: number[];
  hi: number[];
}

export interface Overlap {
  depth: number;
  a: number;
  b: number;
}

function place(scene: SceneDesc, desc: ColliderDesc): Placed {
  const body = scene.bodies[desc.body]!;
  const p = v3.add(body.pos, quat.rotate(body.rot, desc.pos));
  const R = mat3.fromQuat(quat.mul(body.rot, desc.rot));
  const s = desc.shape;
  const half: [number, number, number] =
    s.type === 'box' ? [...s.half] : s.type === 'hull' ? hullReach(s.points) : [0, 'halfLength' in s ? s.halfLength : 0, 0];
  const radius = 'radius' in s ? s.radius : 0;
  const extent = [0, 1, 2].map((k) =>
    s.type === 'box' || s.type === 'hull'
      ? Math.abs(R[3 * k]!) * half[0] + Math.abs(R[3 * k + 1]!) * half[1] + Math.abs(R[3 * k + 2]!) * half[2]
      : Math.abs(R[3 * k + 1]!) * half[1] + radius,
  );
  return {
    desc,
    kind: KIND[s.type],
    p: Float64Array.from(p),
    R: Float64Array.from(R),
    half: Float64Array.from(half),
    radius,
    ...(s.type === 'hull' ? { hull: hullOf(s.points) } : {}),
    lo: p.map((c, k) => c - extent[k]!),
    hi: p.map((c, k) => c + extent[k]!),
  };
}

export function deepestOverlap(scene: SceneDesc): Overlap {
  const excluded = new Set<string>();
  for (const j of scene.joints) {
    if (!j.collide) excluded.add(`${Math.min(j.bodyA, j.bodyB)}:${Math.max(j.bodyA, j.bodyB)}`);
  }
  const dynamic = (i: number): boolean => scene.bodies[i]!.motion === 'dynamic';
  const solids = scene.colliders.map((c) => place(scene, c));
  const set = new ContactSet();
  let worst: Overlap = { depth: -Infinity, a: -1, b: -1 };

  const test = (i: number, j: number): void => {
    const a = solids[i]!.desc;
    const b = solids[j]!.desc;
    if (a.body === b.body || !(dynamic(a.body) || dynamic(b.body))) return;
    if ((a.family !== 0 && a.family === b.family) || !(a.group & b.mask) || !(b.group & a.mask)) return;
    if (excluded.has(`${Math.min(a.body, b.body)}:${Math.max(a.body, b.body)}`)) return;
    const count = collide(solids[i]!, solids[j]!, 0, set);
    for (let c = 0; c < count; c++) {
      if (set.depth[c]! > worst.depth) worst = { depth: set.depth[c]!, a: a.body, b: b.body };
    }
  };

  // Uniform grid over the bounded shapes. Shapes much larger than a cell are tested against everything instead.
  const bounded = solids.map((_, i) => i).filter((i) => solids[i]!.kind !== SOLID_PLANE);
  const sizes = bounded.map((i) => Math.max(...[0, 1, 2].map((k) => solids[i]!.hi[k]! - solids[i]!.lo[k]!)));
  const cell = Math.max(1e-3, [...sizes].sort((x, y) => x - y)[Math.floor(sizes.length * 0.9)] ?? 1);
  const grid = new Map<string, number[]>();
  const large: number[] = [];
  const small: number[] = [];
  bounded.forEach((i, n) => (sizes[n]! > 4 * cell ? large : small).push(i));
  const touches = (i: number, j: number): boolean =>
    [0, 1, 2].every((k) => solids[i]!.lo[k]! <= solids[j]!.hi[k]! && solids[j]!.lo[k]! <= solids[i]!.hi[k]!);
  for (const i of small) {
    const s = solids[i]!;
    const from = s.lo.map((v) => Math.floor(v / cell));
    const to = s.hi.map((v) => Math.floor(v / cell));
    const near = new Set<number>();
    for (let x = from[0]!; x <= to[0]!; x++) {
      for (let y = from[1]!; y <= to[1]!; y++) {
        for (let z = from[2]!; z <= to[2]!; z++) {
          const key = `${x},${y},${z}`;
          let list = grid.get(key);
          if (!list) grid.set(key, (list = []));
          for (const j of list) near.add(j);
          list.push(i);
        }
      }
    }
    for (const j of near) if (touches(i, j)) test(j, i);
  }
  large.forEach((i, n) => {
    for (const j of small) if (touches(i, j)) test(i, j);
    for (let m = 0; m < n; m++) if (touches(i, large[m]!)) test(large[m]!, i);
  });
  solids.forEach((s, i) => {
    if (s.kind === SOLID_PLANE) for (const j of bounded) test(j, i);
  });
  return worst;
}
