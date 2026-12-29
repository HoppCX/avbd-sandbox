import { beforeAll, expect, test } from 'vitest';
import { compiled } from '../../src/gpu/compile.ts';
import type { Capacities, WorldBuffers } from '../../src/gpu/buffers.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { BF, BODY, BODY_WORDS, CNT, COLLIDER, COLLIDER_WORDS, IA, NONE, PARAMS, POSE_WORDS } from '../../src/gpu/layout.ts';
import { Broadphase, PAIR_WORKGROUP } from '../../src/gpu/passes/broadphase.ts';
import type { Vec3 } from '../../src/scene/types.ts';
import { storage, testDevice } from './helpers.ts';
import { random } from './rng.ts';
import { SceneMaker, between, failOnDeviceErrors, inCube, makeBuffers, overlap, randomQuat, randomShape, readTree, submit } from './broadphase-scene.ts';

let device: GPUDevice;
beforeAll(async () => { device = await testDevice(); });
failOnDeviceErrors();

interface Result {
  box: string[];
  other: string[];
  dropped: number;
  boxArgs: number[];
  otherArgs: number[];
  buffers: WorldBuffers;
  broadphase: Broadphase;
}

async function collect(buffers: WorldBuffers, broadphase: Broadphase): Promise<Result> {
  const counters = new Uint32Array(await readBuffer(device, buffers.counters));
  const pairs = new Uint32Array(await readBuffer(device, buffers.pairs));
  const args = new Uint32Array(await readBuffer(device, buffers.indirect));
  const nBox = counters[CNT.PAIRS_BOX]!, nOther = counters[CNT.PAIRS_OTHER]!, cap = buffers.caps.pairs;
  const at = (k: number): string => `${pairs[2 * k]},${pairs[2 * k + 1]}`;
  return {
    box: Array.from({ length: nBox }, (_, k) => at(k)),
    other: Array.from({ length: nOther }, (_, k) => at(cap - 1 - k)),
    dropped: counters[CNT.PAIRS_DROPPED]!,
    boxArgs: [...args.subarray(IA.PAIRS_BOX * 4, IA.PAIRS_BOX * 4 + 4)],
    otherArgs: [...args.subarray(IA.PAIRS_OTHER * 4, IA.PAIRS_OTHER * 4 + 4)],
    buffers, broadphase,
  };
}

async function run(maker: SceneMaker, caps: Partial<Capacities> = {}, edit?: (b: WorldBuffers) => void): Promise<Result> {
  const buffers = makeBuffers(device, maker.scene(), caps);
  edit?.(buffers);
  const broadphase = Broadphase.create(device, buffers);
  await compiled(device);
  submit(device, (pass) => broadphase.encode(pass));
  return collect(buffers, broadphase);
}

/** The rules of docs/ARCHITECTURE.md, "Broadphase tree", over all n^2 / 2 pairs. */
async function bruteForce(maker: SceneMaker, buffers: WorldBuffers): Promise<{ box: string[]; other: string[] }> {
  const { aabbs } = await readTree(device, buffers);
  const excluded = new Set(maker.joints.filter((j) => !j.collide).flatMap((j) => [`${j.bodyA},${j.bodyB}`, `${j.bodyB},${j.bodyA}`]));
  const box: string[] = [], other: string[] = [];
  const c = maker.colliders;
  for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) {
    if (!overlap(aabbs, i, aabbs, j)) continue;
    const a = c[i]!, b = c[j]!;
    if (a.body === b.body || (a.family !== 0 && a.family === b.family)) continue;
    if (maker.bodies[a.body]!.motion !== 'dynamic' && maker.bodies[b.body]!.motion !== 'dynamic') continue;
    if ((a.group & b.mask) === 0 || (b.group & a.mask) === 0) continue;
    if (excluded.has(`${a.body},${b.body}`)) continue;
    (a.shape.type === 'box' && b.shape.type === 'box' ? box : other).push(`${i},${j}`);
  }
  return { box, other };
}

async function check(maker: SceneMaker, atLeast: number): Promise<Result> {
  const got = await run(maker), want = await bruteForce(maker, got.buffers);
  expect(want.box.length + want.other.length).toBeGreaterThanOrEqual(atLeast);
  expect(got.dropped).toBe(0);
  // Sorted lists, not sets: a pair reported twice must fail.
  expect(got.box.toSorted()).toEqual(want.box.toSorted());
  expect(got.other.toSorted()).toEqual(want.other.toSorted());
  expect(got.boxArgs).toEqual([Math.ceil(got.box.length / PAIR_WORKGROUP), 1, 1, got.box.length]);
  expect(got.otherArgs).toEqual([Math.ceil(got.other.length / PAIR_WORKGROUP), 1, 1, got.other.length]);
  return got;
}

/** Everything at once: sizes over two and a half decades, all motions, compounds, families, filters, joints. */
function zoo(n: number, seed: number, spread: number): SceneMaker {
  const r = random(seed), m = new SceneMaker();
  for (let i = 0; i < n; i++) {
    const motion = r() < 0.25 ? 'static' : r() < 0.1 ? 'kinematic' : 'dynamic';
    const size = 0.02 * 10 ** (r() ** 5 * 2.5);
    const body = m.body(inCube(r, spread), motion, { rot: randomQuat(r), linVel: motion === 'static' ? [0, 0, 0] : inCube(r, 5), angVel: motion === 'static' ? [0, 0, 0] : inCube(r, 3) });
    const family = r() < 0.3 ? 1 + Math.floor(r() * 3) : r() < 0.05 ? 0xfffffff0 + Math.floor(r() * 3) : 0;
    const group = 1 << Math.floor(r() * 3), mask = r() < 0.5 ? 0xffff : Math.floor(r() * 8);
    for (let k = r() < 0.2 ? 3 : 1; k > 0; k--) m.collider(body, randomShape(r, size), { pos: inCube(r, size * 0.5), rot: randomQuat(r), family, group, mask });
  }
  for (let k = 0; k < n; k++) {
    const a = Math.floor(r() * n), b = Math.floor(r() * n);
    if (a !== b) m.joint(a, b, r() < 0.3);
  }
  return m;
}

test.each([[60, 1, 0.6], [300, 2, 1.5], [1200, 3, 2.5], [2500, 4, 4]])('random zoo of %i bodies', async (n, seed, spread) => { await check(zoo(n, seed, spread), n / 4); });

test('clusters far apart', async () => {
  const r = random(12), m = new SceneMaker();
  for (let c = 0; c < 6; c++) {
    const at = inCube(r, 3000);
    for (let i = 0; i < 150; i++) m.solid([at[0] + between(r, -1, 1), at[1] + between(r, -1, 1), at[2] + between(r, -1, 1)], randomShape(r, 0.15));
  }
  await check(m, 300);
});

test('a floor, walls and a giant ball among thousands of small boxes', async () => {
  const r = random(13), m = new SceneMaker();
  m.solid([0, -0.5, 0], { type: 'box', half: [100, 0.5, 100] }, 'static');
  for (let i = 0; i < 3000; i++) m.solid([between(r, -20, 20), between(r, 0.1, 0.25), between(r, -20, 20)], { type: 'box', half: [0.25, 0.25, 0.25] });
  m.solid([3, 4, 3], { type: 'sphere', radius: 5 });
  m.solid([-20, 0, 0], { type: 'box', half: [0.5, 50, 50] }, 'static');
  m.solid([0, 0, -20], { type: 'box', half: [50, 50, 0.5] }, 'static');
  const got = await check(m, 3000);
  expect(got.box.filter((p) => p.startsWith('0,')).length).toBeGreaterThanOrEqual(3000);
});

test('identical centres: every pair overlaps', async () => {
  const m = new SceneMaker();
  for (let i = 0; i < 80; i++) m.solid([1, 2, 3], i % 2 ? { type: 'box', half: [0.5, 0.5, 0.5] } : { type: 'sphere', radius: 0.5 });
  const got = await check(m, 80 * 79 / 2);
  expect(got.box.length).toBe(40 * 39 / 2);
});

test.each([0, 1, 2, 4, 16, 64, 256])('%i colliders', async (n) => {
  const m = new SceneMaker();
  if (n === 0) m.body([0, 0, 0]);
  for (let i = 0; i < n; i++) m.solid([i * 0.9, 0, 0], { type: 'box', half: [0.5, 0.5, 0.5] });
  const got = await check(m, Math.max(0, n - 1));
  expect(got.box.length).toBe(Math.max(0, n - 1));
});

test('a static anchor with many jointed partners', async () => {
  const m = new SceneMaker();
  const hub = m.solid([0, 0, 0], { type: 'box', half: [20, 1, 20] }, 'static');
  const r = random(4);
  for (let i = 0; i < 400; i++) {
    const b = m.solid([between(r, -18, 18), 1.2, between(r, -18, 18)], { type: 'box', half: [0.3, 0.3, 0.3] });
    if (i % 2 === 0) m.joint(hub, b, i % 8 === 0);
  }
  const got = await check(m, 200);
  expect(got.box.filter((p) => p.startsWith('0,')).length).toBe(250);
});

test('disabled colliders and dead bodies take no part', async () => {
  const m = new SceneMaker();
  for (let i = 0; i < 20; i++) m.solid([0, 0, 0], { type: 'box', half: [1, 1, 1] });
  const got = await run(m, {}, (b) => {
    device.queue.writeBuffer(b.colliders, (3 * COLLIDER_WORDS + COLLIDER.shape) * 4, new Uint32Array([NONE]));
    device.queue.writeBuffer(b.bodies, (5 * BODY_WORDS + BODY.flags) * 4, new Uint32Array([BF.DEAD]));
  });
  expect(got.box.length).toBe(18 * 17 / 2);
  expect(got.box.some((p) => p.split(',').some((x) => x === '3' || x === '5'))).toBe(false);
});

test('repeated steps start from clean counters', async () => {
  const m = zoo(200, 21, 1.2), first = await run(m);
  submit(device, (pass) => { first.broadphase.encode(pass); first.broadphase.encode(pass); });
  const again = await collect(first.buffers, first.broadphase);
  expect(again.box.toSorted()).toEqual(first.box.toSorted());
  expect(again.other.toSorted()).toEqual(first.other.toSorted());
});

// 60 boxes and 60 spheres in one spot: 1770 box-box pairs and 5370 others, 7140 together.
test.each([1, 7, 500, 1770, 5000, 7139, 7140, 7141])('overflow with room for %i pairs', async (capacity) => {
  const m = new SceneMaker();
  for (let i = 0; i < 120; i++) m.solid([0, 0, 0], i % 2 ? { type: 'box', half: [0.5, 0.5, 0.5] } : { type: 'sphere', radius: 0.5 });
  // Guard words behind the pair buffer: bind a larger buffer than the capacity says.
  const guard = 64;
  const got = await run(m, { pairs: capacity + guard }, (b) => {
    b.paramWords.u[PARAMS.pairCapacity] = capacity;
    b.uploadParams();
    device.queue.writeBuffer(b.pairs, 0, new Uint32Array(2 * (capacity + guard)).fill(NONE));
  });
  const counters = new Uint32Array(await readBuffer(device, got.buffers.counters));
  const stored = Math.min(capacity, 7140), nBox = counters[CNT.PAIRS_BOX]!, nOther = counters[CNT.PAIRS_OTHER]!;
  expect(nBox + nOther).toBe(stored);
  expect(got.dropped).toBe(7140 - stored);
  const words = new Uint32Array(await readBuffer(device, got.buffers.pairs));
  const seen = new Set<string>();
  for (let k = 0; k < capacity + guard; k++) {
    const i = words[2 * k]!, j = words[2 * k + 1]!;
    if (k >= nBox && (k < capacity - nOther || k >= capacity)) { expect([i, j]).toEqual([NONE, NONE]); continue; }
    expect(i).toBeLessThan(j);
    expect(j).toBeLessThan(120);
    expect(i % 2 === 1 && j % 2 === 1).toBe(k < nBox);
    seen.add(`${i},${j}`);
  }
  expect(seen.size).toBe(stored);
  expect(got.boxArgs[3]).toBe(nBox);
  expect(got.otherArgs[3]).toBe(nOther);
});

test('leaves in the order of an earlier build find the same pairs', async () => {
  const maker = zoo(900, 8, 2.5), got = await run(maker), r = random(17);
  const before = [...got.box, ...got.other].toSorted();
  const poses = new Float32Array(await readBuffer(device, got.buffers.poses));
  maker.bodies.forEach((b, i) => { if (b.motion === 'dynamic') for (let k = 0; k < 3; k++) poses[i * POSE_WORDS + k]! += between(r, -0.6, 0.6); });
  device.queue.writeBuffer(got.buffers.poses, 0, poses);
  submit(device, (pass) => got.broadphase.encode(pass, false));
  const now = await collect(got.buffers, got.broadphase), want = await bruteForce(maker, got.buffers);
  expect(now.box.toSorted()).toEqual(want.box.toSorted());
  expect(now.other.toSorted()).toEqual(want.other.toSorted());
  expect([...now.box, ...now.other].toSorted()).not.toEqual(before);
});

test('a pair missed by neither side when bodies approach fast', async () => {
  // 40 m/s towards each other with a gap of 1 m: they meet within one 60 Hz step. Moving apart, they must not pair up.
  const make = (v: number): SceneMaker => {
    const m = new SceneMaker(), ball = { type: 'sphere', radius: 0.1 } as const;
    const vel = (s: number): { linVel: Vec3; gravityScale: number } => ({ linVel: [s * v, 0, 0], gravityScale: 0 });
    m.solid([0, 0, 0], ball, 'dynamic', vel(1));
    m.solid([1.2, 0, 0], ball, 'dynamic', vel(-1));
    return m;
  };
  expect((await run(make(40))).other).toEqual(['0,1']);
  expect((await run(make(-40))).other).toEqual([]);
});

test('large scene: 30,000 boxes on a floor', async () => {
  const m = new SceneMaker(), side = 100;
  m.solid([0, -0.5, 0], { type: 'box', half: [100, 0.5, 100] }, 'static');
  // Three layers, each box overlapping exactly its axis neighbours' skins.
  for (let y = 0; y < 3; y++) for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) {
    m.solid([x, y + 0.5, z], { type: 'box', half: [0.5, 0.5, 0.5] }, 'dynamic', { gravityScale: 0 });
  }
  const got = await run(m);
  // The skins also bridge the diagonals, so count all 26 neighbours: pairs of cells at most one apart on every axis.
  const lines = (n: number): number => 3 * n - 2; // ordered pairs |a - b| <= 1 on one axis
  const neighbours = (lines(side) * lines(side) * lines(3) - side * side * 3) / 2;
  expect(got.dropped).toBe(0);
  expect(got.box.length).toBe(neighbours + side * side);
  expect(new Set(got.box).size).toBe(got.box.length);
});

test('indirect buffer drives a dispatch of the right size', async () => {
  const m = zoo(300, 33, 1.5), got = await run(m);
  const module = device.createShaderModule({ code: `
    @group(0) @binding(0) var<storage, read_write> n: atomic<u32>;
    @compute @workgroup_size(${PAIR_WORKGROUP}) fn main() { atomicAdd(&n, 1u); }` });
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module } });
  const counter = storage(device, 16);
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: counter } }] });
  submit(device, (pass) => {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroupsIndirect(got.buffers.indirect, IA.PAIRS_OTHER * 16);
  });
  const invocations = new Uint32Array(await readBuffer(device, counter))[0]!;
  expect(invocations).toBeGreaterThanOrEqual(got.other.length);
  expect(invocations - got.other.length).toBeLessThan(PAIR_WORKGROUP);
});
