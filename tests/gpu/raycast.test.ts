import { beforeAll, expect, test } from 'vitest';
import { compileNow, compiled } from '../../src/gpu/compile.ts';
import { bind, computeLayout, createKernel, readBuffer } from '../../src/gpu/kernel.ts';
import { BF, BODY, NONE, PLANE_BIT } from '../../src/gpu/layout.ts';
import type { WorldBuffers } from '../../src/gpu/buffers.ts';
import { Broadphase } from '../../src/gpu/passes/broadphase.ts';
import { Raycaster } from '../../src/gpu/passes/raycast.ts';
import { hullOf, placedHull } from '../../src/math/hull.ts';
import type { Shape, Vec3 } from '../../src/scene/types.ts';
import { storage, testDevice } from './helpers.ts';
import { random } from './rng.ts';
import { SceneMaker, add, between, conjugate, failOnDeviceErrors, inCube, makeBuffers, randomQuat, randomShape, rotate, submit } from './broadphase-scene.ts';

let device: GPUDevice;
beforeAll(async () => { device = await testDevice(); });
failOnDeviceErrors();

async function world(maker: SceneMaker, edit?: (b: WorldBuffers) => void): Promise<{ buffers: WorldBuffers; broadphase: Broadphase; caster: Raycaster }> {
  const buffers = makeBuffers(device, maker.scene());
  edit?.(buffers);
  const broadphase = Broadphase.create(device, buffers), caster = Raycaster.create(device, buffers);
  void compileNow(caster.needs());
  await compiled(device);
  submit(device, (pass) => broadphase.encodeTree(pass));
  return { buffers, broadphase, caster };
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: Vec3): Vec3 => { const n = Math.hypot(...v); return [v[0] / n, v[1] / n, v[2] / n]; };

function signedDistance(s: Shape, p: Vec3): number {
  switch (s.type) {
    case 'sphere': return Math.hypot(...p) - s.radius;
    case 'capsule': return Math.hypot(p[0], p[1] - Math.min(s.halfLength, Math.max(-s.halfLength, p[1])), p[2]) - s.radius;
    case 'plane': return p[1];
    case 'cylinder': {
      const e = [Math.hypot(p[0], p[2]) - s.radius, Math.abs(p[1]) - s.halfLength];
      return Math.hypot(...e.map((x) => Math.max(x, 0))) + Math.min(0, Math.max(...e));
    }
    // Exact inside, and outside of everything but edges and corners.
    case 'hull': return Math.max(...hullOf(s.points).faces.map((f) => dot(f.normal, p) - f.offset));
    case 'box': {
      const q = p.map((x, k) => Math.abs(x) - s.half[k]!);
      return Math.hypot(...q.map((x) => Math.max(x, 0))) + Math.min(0, Math.max(...q));
    }
  }
}

interface Reference { collider: number; t: number; normal: Vec3; /** Smallest distance to any surface the ray passes without hitting. */ clearance: number }

/** Independent reference: sphere tracing of exact signed distances in f64, one collider at a time. */
function march(maker: SceneMaker, o: Vec3, d: Vec3, tMax: number): Reference | null {
  let best: Reference | null = null, clearance = Infinity;
  let solid = 0, flat = 0;
  for (const c of maker.colliders) {
    const id = c.shape.type === 'plane' ? PLANE_BIT | flat++ : solid++;
    const b = maker.bodies[c.body]!;
    const local = (p: Vec3): Vec3 => rotate(conjugate(c.rot), add(rotate(conjugate(b.rot), add(p, b.pos, -1)), c.pos, -1));
    const lo = local(o), ld = rotate(conjugate(c.rot), rotate(conjugate(b.rot), d));
    const f = (t: number): number => signedDistance(c.shape, add(lo, ld, t));
    if (f(0) < 0) continue;
    let t = 0, near = Infinity, hit = false;
    for (let k = 0; k < 4000 && t < tMax; k++) {
      const s = f(t);
      if (s < 1e-9) { hit = true; break; }
      near = Math.min(near, s);
      t += s;
    }
    if (!hit) { clearance = Math.min(clearance, near); continue; }
    if (best && best.t <= t) continue;
    const e = 1e-6, p = add(lo, ld, t);
    const g = [0, 1, 2].map((k) => { const h: Vec3 = [0, 0, 0]; h[k] = e; return signedDistance(c.shape, add(p, h)) - signedDistance(c.shape, add(p, h, -1)); }) as Vec3;
    best = { collider: id, t, normal: rotate(b.rot, rotate(c.rot, unit(g))), clearance: 0 };
  }
  if (best) best.clearance = clearance;
  return best;
}

interface Answer { collider: number; t: number; normal: Vec3; any: boolean }

/** Many rays in one dispatch through the importable module, closest-hit and any-hit side by side. */
async function trace(b: WorldBuffers, rays: { o: Vec3; d: Vec3; tMin?: number; tMax?: number }[]): Promise<Answer[]> {
  const layout = computeLayout(device, 'test', ['uniform', 'read', 'read', 'read', 'read', 'read', 'rw']);
  const pipeline = await createKernel(device, { label: 'test', layouts: [layout], code: `
    #import "raycast"
    #import "ray_hull"
    struct Out { n: vec3f, t: f32, collider: u32, any: u32 }
    @group(0) @binding(0) var<uniform> params: Params;
    @group(0) @binding(1) var<storage, read> bvh: array<Aabb>;
    @group(0) @binding(2) var<storage, read> leaves: array<u32>;
    @group(0) @binding(3) var<storage, read> colliders: array<Collider>;
    @group(0) @binding(4) var<storage, read> poses: array<Pose>;
    @group(0) @binding(5) var<storage, read> rays: array<Ray>;
    @group(0) @binding(6) var<storage, read_write> results: array<Out>;
    fn rayNode(i: u32) -> Aabb { return bvh[i]; }
    fn rayLeaf(i: u32) -> u32 { return leaves[i]; }
    fn rayCollider(i: u32) -> Collider { return colliders[i]; }
    fn rayPose(body: u32) -> Pose { return poses[body]; }
    @compute @workgroup_size(32) fn main(@builtin(global_invocation_id) id: vec3u) {
      if (id.x >= arrayLength(&rays)) { return; }
      let hit = traceClosest(rays[id.x], params.bvhLeafCount);
      results[id.x] = Out(hit.n, hit.t, hit.collider, u32(traceAny(rays[id.x], params.bvhLeafCount)));
    }` });
  const words = new Float32Array(rays.length * 8);
  rays.forEach((r, i) => words.set([...r.o, r.tMin ?? 0, ...r.d, r.tMax ?? 1e6], i * 8));
  const input = storage(device, words), output = storage(device, rays.length * 32);
  submit(device, (pass) => {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind(device, layout, [b.params, b.bvh, b.leaves, b.colliders, b.poses, input, output]));
    pass.dispatchWorkgroups(Math.ceil(rays.length / 32));
  });
  const bytes = await readBuffer(device, output), f = new Float32Array(bytes), u = new Uint32Array(bytes);
  return rays.map((_, i) => ({ normal: [f[i * 8]!, f[i * 8 + 1]!, f[i * 8 + 2]!], t: f[i * 8 + 3]!, collider: u[i * 8 + 4]!, any: u[i * 8 + 5] === 1 }));
}

function clutter(n: number, seed: number, spread: number): SceneMaker {
  const r = random(seed), m = new SceneMaker();
  for (let i = 0; i < n; i++) {
    const b = m.body(inCube(r, spread), i % 3 ? 'dynamic' : 'static', { rot: randomQuat(r) });
    m.collider(b, randomShape(r, 0.05 * 10 ** (r() ** 2 * 1.7)), { pos: inCube(r, 0.3), rot: randomQuat(r) });
  }
  return m;
}

test('closest and any hit agree with sphere tracing', async () => {
  const m = clutter(900, 5, 12), r = random(6), { buffers } = await world(m);
  const rays = Array.from({ length: 1500 }, (_, i) => {
    const o = inCube(r, i % 4 === 0 ? 10 : 40);
    // Rays from a distance aim into the clutter; those from inside go anywhere. Every tenth is parallel to an axis.
    const axis: Vec3 = [0, 0, 0];
    axis[i % 3] = r() < 0.5 ? 1 : -1;
    return { o, d: i % 10 === 0 ? axis : unit(add(inCube(r, 10), o, i % 4 === 0 ? 0 : -1)) };
  });
  const got = await trace(buffers, rays);
  let hits = 0, grazing = 0;
  rays.forEach((ray, i) => {
    const want = march(m, ray.o, ray.d, 1e3), g = got[i]!;
    expect(g.any).toBe(g.collider !== NONE);
    if (!want) { if (g.collider !== NONE) grazing++; return; }
    if (g.collider !== want.collider) { grazing++; return; }
    hits++;
    const cos = -dot(want.normal, ray.d);
    expect(Math.abs(g.t - want.t) * Math.max(cos, 0.01)).toBeLessThan(2e-4);
    if (cos > 0.02) expect(dot(g.normal, want.normal)).toBeGreaterThan(0.99);
  });
  expect(hits).toBeGreaterThan(700);
  // Rays that touch a silhouette within rounding error may go either way, but there are next to none.
  expect(grazing).toBeLessThanOrEqual(2);
});

test('any hit respects the interval', async () => {
  const m = new SceneMaker();
  m.solid([0, 0, 0], { type: 'sphere', radius: 1 });
  const { buffers } = await world(m);
  const o: Vec3 = [-5, 0, 0], d: Vec3 = [1, 0, 0];
  const got = await trace(buffers, [{ o, d }, { o, d, tMax: 3.9 }, { o, d, tMax: 4.1 }, { o, d, tMin: 4.1 }, { o: [0.5, 0, 0], d }, { o, d: [-1, 0, 0] }]);
  expect(got.map((g) => g.any)).toEqual([true, false, true, false, false, false]);
  expect(got.map((g) => g.collider !== NONE)).toEqual([true, false, true, false, false, false]);
  expect(got[0]!.t).toBeCloseTo(4, 5);
});

test('small distant sphere and capsule keep their precision', async () => {
  const m = new SceneMaker();
  m.solid([1000, 0, 0], { type: 'sphere', radius: 0.05 });
  m.solid([0, 1000, 0], { type: 'capsule', radius: 0.05, halfLength: 1 });
  const { buffers } = await world(m);
  const got = await trace(buffers, [
    { o: [0, 0, 0], d: [1, 0, 0] }, { o: [0, 0.04, 0], d: [1, 0, 0] }, { o: [0, 0, 0], d: [0, 1, 0] }, { o: [-1000, 1000.5, 0.04], d: [1, 0, 0] },
  ]);
  expect(got.map((g) => g.collider)).toEqual([0, 0, 1, 1]);
  expect(got[0]!.t).toBeCloseTo(999.95, 3);
  expect(got[1]!.t).toBeCloseTo(999.97, 3);
  expect(got[1]!.normal[1]).toBeCloseTo(0.8, 2);
  expect(got[2]!.t).toBeCloseTo(998.95, 3);
  expect(got[2]!.normal[1]).toBeCloseTo(-1, 5);
  expect(got[3]!.t).toBeCloseTo(999.97, 3);
  expect(got[3]!.normal[2]).toBeCloseTo(0.8, 2);
});

test('cast: body, local point, normal, distance, planes and dynamic flag', async () => {
  const m = new SceneMaker();
  const quarter = Math.SQRT1_2;
  const ground = m.body([0, 0, 0], 'static');
  m.collider(ground, { type: 'plane' });
  const wall = m.body([20, 0, 0], 'static');
  m.collider(wall, { type: 'plane' }, { rot: [0, 0, quarter, quarter] }); // normal +Y becomes -X
  const box = m.body([0, 2, 0], 'dynamic', { rot: [0, quarter, 0, quarter] }); // 90 degrees about Y
  m.collider(box, { type: 'box', half: [0.5, 0.5, 2] }, { pos: [0, 1, 0] });
  const { caster } = await world(m);

  const hit = (await caster.cast([-10, 3.25, 0.1], [3, 0, 0]))!;
  expect(hit).toMatchObject({ body: box, collider: 0, dynamic: true });
  expect(hit.distance).toBeCloseTo(8, 5);
  hit.normal.forEach((x, k) => expect(x).toBeCloseTo([-1, 0, 0][k]!, 5));
  hit.point.forEach((x, k) => expect(x).toBeCloseTo([-2, 3.25, 0.1][k]!, 5));
  hit.local.forEach((x, k) => expect(x).toBeCloseTo([-0.1, 1.25, -2][k]!, 5));

  const floor = (await caster.cast([5, 4, 5], [0, -2, 0]))!;
  expect(floor).toMatchObject({ body: ground, collider: PLANE_BIT, dynamic: false });
  expect(floor.distance).toBeCloseTo(4, 5);
  const side = (await caster.cast([5, 4, 5], [1, 0, 0]))!;
  expect(side).toMatchObject({ body: wall, collider: PLANE_BIT | 1 });
  expect(side.distance).toBeCloseTo(15, 4);
  expect(side.normal[0]).toBeCloseTo(-1, 5);

  expect(await caster.cast([5, 4, 5], [0, 1, 0])).toBeNull();
  expect(await caster.cast([5, 4, 5], [0, -1, 0], { maxDistance: 3.9 })).toBeNull();
  expect(await caster.cast([5, 4, 5], [0, 0, 0])).toBeNull();
  expect(await caster.cast([5, NaN, 5], [0, -1, 0])).toBeNull();
});

test('a burst of casts returns every answer to its own caller', async () => {
  const m = new SceneMaker();
  for (let i = 0; i < 50; i++) m.solid([i * 2, 0, 0], { type: 'sphere', radius: 0.5 });
  const { caster } = await world(m);
  const answers = await Promise.all(Array.from({ length: 50 }, (_, i) => caster.cast([i * 2, 10 + i, 0], [0, -1, 0])));
  answers.forEach((a, i) => { expect(a!.body).toBe(i); expect(a!.distance).toBeCloseTo(9.5 + i, 4); });
  // Ring full: hover queries are dropped, clicks still wait their turn.
  const busy = Array.from({ length: 8 }, () => caster.cast([0, 10, 0], [0, -1, 0]));
  const hover = caster.cast([0, 10, 0], [0, -1, 0], { droppable: true }), click = caster.cast([4, 10, 0], [0, -1, 0]);
  expect(await hover).toBeNull();
  expect((await click)!.body).toBe(2);
  expect((await Promise.all(busy)).every((a) => a!.body === 0)).toBe(true);
  // Destroying with work in flight settles every promise.
  const last = Array.from({ length: 12 }, () => caster.cast([0, 10, 0], [0, -1, 0]));
  caster.destroy();
  await Promise.all(last);
  expect(await caster.cast([0, 10, 0], [0, -1, 0])).toBeNull();
});

test('empty world, dead bodies and refitted poses', async () => {
  const empty = new SceneMaker();
  empty.body([0, 0, 0]);
  expect(await (await world(empty)).caster.cast([0, 10, 0], [0, -1, 0])).toBeNull();

  const m = new SceneMaker(), r = random(1);
  m.solid([0, 5, 0], { type: 'sphere', radius: 0.5 });
  m.solid([0, 0, 0], { type: 'sphere', radius: 0.5 });
  for (let i = 0; i < 30; i++) m.solid([between(r, 5, 9), 0, 0], { type: 'sphere', radius: 0.5 });
  const { buffers, broadphase, caster } = await world(m, (b) => {
    device.queue.writeBuffer(b.bodies, BODY.flags * 4, new Uint32Array([BF.DEAD]));
  });
  expect((await caster.cast([0, 10, 0], [0, -1, 0]))!.body).toBe(1);
  device.queue.writeBuffer(buffers.poses, 8 * 4, new Float32Array([0, 0, 50]));
  expect(await caster.cast([0, 10, 50], [0, -1, 0])).toBeNull();
  submit(device, (pass) => broadphase.encodeRefit(pass));
  expect((await caster.cast([0, 10, 50], [0, -1, 0]))!.body).toBe(1);
});

test('faces of cylinders and hulls: normals, starts inside, precision far away', async () => {
  const m = new SceneMaker(), wedge = placedHull([[-1, 0, -1], [1, 0, -1], [-1, 1, -1], [-1, 0, 1], [1, 0, 1], [-1, 1, 1]]);
  m.solid([0, 0, 0], { type: 'cylinder', radius: 0.5, halfLength: 1 });
  m.solid([1000, 0, 0], wedge.shape, 'dynamic', { rot: wedge.rot });
  const { caster } = await world(m);
  const cap = (await caster.cast([0.3, 5, 0.3], [0, -1, 0]))!, side = (await caster.cast([5, 0.9, 0], [-1, 0, 0]))!;
  expect([cap.collider, cap.distance, ...cap.normal]).toEqual([0, 4, 0, 1, 0].map((x) => expect.closeTo(x, 5)));
  expect([side.collider, side.distance, ...side.normal]).toEqual([0, 4.5, 1, 0, 0].map((x) => expect.closeTo(x, 5)));
  expect(await caster.cast([0.36, 5, 0.36], [0, -1, 0])).toBeNull();
  // From inside there is nothing in the way but the wedge, whose back is a third of its length from the middle.
  const back = (await caster.cast([0, 0, 0], [1, 0, 0]))!;
  expect(back.collider).toBe(1);
  expect(back.distance).toBeCloseTo(1000 - 2 / 3, 3);
  back.normal.forEach((x, k) => expect(x).toBeCloseTo([-1, 0, 0][k]!, 5));
  const slope = (await caster.cast([1000, 5, 0], [0, -1, 0]))!;
  expect(slope.normal.map((x) => x * Math.sqrt(5))).toEqual([1, 2, 0].map((x) => expect.closeTo(x, 4)));
  expect(await caster.cast([1000, 0, 0], [1, 0, 0])).toBeNull();
});
