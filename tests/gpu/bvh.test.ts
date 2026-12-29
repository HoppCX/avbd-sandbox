import { beforeAll, expect, test } from 'vitest';
import { compiled } from '../../src/gpu/compile.ts';
import { nextPow4, type WorldBuffers } from '../../src/gpu/buffers.ts';
import { AABB_WORDS, BF, BODY, BODY_WORDS, NONE, PARAMS, POSE_WORDS, VELOCITY_WORDS } from '../../src/gpu/layout.ts';
import { Broadphase } from '../../src/gpu/passes/broadphase.ts';
import { hullReach } from '../../src/math/hull.ts';
import type { ColliderDesc, Quat, Vec3 } from '../../src/scene/types.ts';
import { testDevice } from './helpers.ts';
import { random } from './rng.ts';
import {
  SceneMaker, add, between, boxOf, failOnDeviceErrors, inCube, makeBuffers, overlap, randomQuat, randomShape, readTree, rotate, submit, type Tree,
} from './broadphase-scene.ts';

const H = 1 / 60;
const G: Vec3 = [0, -9.81, 0];
let device: GPUDevice;
beforeAll(async () => { device = await testDevice(); });
failOnDeviceErrors();

async function build(maker: SceneMaker, edit?: (b: WorldBuffers) => void): Promise<{ tree: Tree; buffers: WorldBuffers; broadphase: Broadphase }> {
  const buffers = makeBuffers(device, maker.scene());
  edit?.(buffers);
  const broadphase = Broadphase.create(device, buffers);
  await compiled(device);
  submit(device, (pass) => broadphase.encodeTree(pass));
  return { tree: await readTree(device, buffers), buffers, broadphase };
}

/** Structure: leaves are a permutation in padding order, every node is exactly the union of its children, tags included. */
function checkStructure(t: Tree): void {
  expect([...t.leaves.subarray(0, t.count)].sort((a, b) => a - b)).toEqual(Array.from({ length: t.count }, (_, i) => i));
  expect(t.leaves.subarray(t.count).every((x) => x === NONE)).toBe(true);
  const problems: string[] = [];
  for (let s = 0; s < t.leafCount; s++) {
    if (s < t.count) {
      for (let k = 0; k < 8; k++) if (t.nodes[s * 8 + k] !== t.aabbs[t.leaves[s]! * 8 + k]) problems.push(`leaf ${s} is not the box of its collider`);
    } else if (!(t.nodes[s * 8]! > 1e17 && t.nodes[s * 8 + 4]! < -1e17)) problems.push(`padding leaf ${s} is not empty`);
  }
  let start = 0;
  for (let n = t.leafCount; n > 1; n /= 4) {
    for (let j = 0; j < n / 4; j++) {
      for (let k = 0; k < 8; k++) {
        const child = [0, 1, 2, 3].map((c) => t.nodes[(start + 4 * j + c) * 8 + k]!);
        const want = k < 4 ? Math.min(...child) : Math.max(...child);
        if (t.nodes[(start + n + j) * 8 + k] !== want) problems.push(`node ${j} above level of ${n}, word ${k}`);
      }
    }
    start += n;
  }
  expect(problems.slice(0, 5)).toEqual([]);
}

/** Points of a collider's surface in its own frame; extreme points included. */
function surfacePoints(c: ColliderDesc, r: () => number): Vec3[] {
  const s = c.shape, out: Vec3[] = [];
  if (s.type === 'plane') return out;
  for (let k = 0; k < 24; k++) {
    if (s.type === 'hull') out.push(s.points[k % s.points.length]!);
    else if (s.type === 'cylinder') out.push([s.radius * Math.cos(k), k & 1 ? s.halfLength : -s.halfLength, s.radius * Math.sin(k)]);
    else if (s.type === 'box') out.push([s.half[0] * (k & 1 ? 1 : -1), s.half[1] * (k & 2 ? 1 : -1), s.half[2] * (k & 4 ? 1 : -1)]);
    else {
      const d = rotate(randomQuat(r), [0, s.radius, 0]);
      out.push(s.type === 'sphere' ? d : add(d, [0, k & 1 ? s.halfLength : -s.halfLength, 0]));
    }
  }
  return out;
}

const turnBy = (w: Vec3, t: number, q: Quat): Quat => {
  const angle = Math.hypot(...w) * t;
  if (angle === 0) return q;
  const s = Math.sin(angle / 2) / Math.hypot(...w), [x, y, z] = [w[0] * s, w[1] * s, w[2] * s], c = Math.cos(angle / 2);
  return [
    c * q[0] + x * q[3] + y * q[2] - z * q[1], c * q[1] - x * q[2] + y * q[3] + z * q[0],
    c * q[2] + x * q[1] - y * q[0] + z * q[3], c * q[3] - x * q[0] - y * q[1] - z * q[2],
  ];
};

function movingScene(n: number, seed: number): SceneMaker {
  const r = random(seed), m = new SceneMaker();
  for (let i = 0; i < n; i++) {
    const motion = i % 5 === 0 ? 'static' : i % 5 === 1 ? 'kinematic' : 'dynamic';
    const moving = motion !== 'static';
    const body = m.body(inCube(r, 20), motion, {
      rot: randomQuat(r), linVel: moving ? inCube(r, 15) : [0, 0, 0], angVel: moving ? inCube(r, 12) : [0, 0, 0], gravityScale: i % 7 === 0 ? -3 : 1,
    });
    for (let k = 0; k <= i % 3; k++) m.collider(body, randomShape(r, between(r, 0.05, 1.5)), { pos: inCube(r, 0.6), rot: randomQuat(r) });
  }
  return m;
}

test('boxes contain every surface point during the whole substep, and margins bound the motion', async () => {
  const m = movingScene(60, 1), { tree } = await build(m);
  const r = random(2);
  m.colliders.forEach((c, i) => {
    const b = m.bodies[c.body]!, box = boxOf(tree.aabbs, i), margin = tree.margins[c.body]!;
    for (const local of surfacePoints(c, r)) {
      const inBody = add(c.pos, rotate(c.rot, local));
      const at = (t: number): Vec3 => add(add(add(b.pos, b.linVel, t), G, b.motion === 'dynamic' ? b.gravityScale * t * t : 0), rotate(turnBy(b.angVel, t, b.rot), inBody));
      const start = at(0);
      for (const t of [0, H / 3, H]) {
        const p = at(t);
        for (let k = 0; k < 3; k++) {
          expect(p[k]!).toBeGreaterThanOrEqual(box.lo[k]! - 1e-5);
          expect(p[k]!).toBeLessThanOrEqual(box.hi[k]! + 1e-5);
        }
        expect(Math.hypot(...add(p, start, -1))).toBeLessThanOrEqual(margin + 1e-5);
      }
    }
  });
});

test('boxes are tight: no slack beyond margin, none at all for static bodies', async () => {
  const m = movingScene(60, 3), { tree } = await build(m);
  m.colliders.forEach((c, i) => {
    const b = m.bodies[c.body]!, box = boxOf(tree.aabbs, i), margin = tree.margins[c.body]!;
    if (b.motion === 'static') expect(margin).toBe(0);
    const s = c.shape;
    for (let k = 0; k < 3; k++) {
      // Support function of the shape along +k and -k in f64.
      const axis: Vec3 = [0, 0, 0];
      axis[k] = 1;
      const col = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((e) => rotate(b.rot, rotate(c.rot, e as Vec3))[k]!);
      const ext = s.type === 'box' ? s.half.reduce((sum, h, j) => sum + h * Math.abs(col[j]!), 0)
        : s.type === 'capsule' ? s.radius + s.halfLength * Math.abs(col[1]!) : s.type === 'sphere' ? s.radius
        : s.type === 'cylinder' ? s.radius * Math.hypot(col[0]!, col[2]!) + s.halfLength * Math.abs(col[1]!)
        // A hull has the box of its own box.
        : s.type === 'hull' ? hullReach(s.points).reduce((sum, h, j) => sum + h * Math.abs(col[j]!), 0) : NaN;
      const center = add(b.pos, rotate(b.rot, c.pos))[k]!;
      expect(box.lo[k]!).toBeGreaterThanOrEqual(center - ext - margin - 1e-5);
      expect(box.hi[k]!).toBeLessThanOrEqual(center + ext + margin + 1e-5);
      expect(box.hi[k]! - box.lo[k]!).toBeLessThanOrEqual(2 * ext + 2 * margin + 2e-5);
    }
  });
});

test('margin: resting skin, travel, rotation, cap', async () => {
  const m = new SceneMaker();
  const ball = { type: 'sphere', radius: 0.5 } as const;
  const rest = m.solid([0, 0, 0], ball, 'dynamic', { gravityScale: 0 });
  const fast = m.solid([9, 0, 0], ball, 'dynamic', { gravityScale: 0, linVel: [0, 0, 30] });
  const spin = m.solid([18, 0, 0], ball, 'dynamic', { gravityScale: 0, angVel: [0, 6, 0] });
  const wild = m.solid([27, 0, 0], ball, 'dynamic', { linVel: [1e7, 0, 0], angVel: [1e7, 0, 0] });
  const huge = m.solid([200, 0, 0], { type: 'box', half: [50, 1, 50] }, 'dynamic', { gravityScale: 0 });
  const { tree } = await build(m);
  expect(tree.margins[rest]).toBeCloseTo(0.005, 6);
  expect(tree.margins[fast]).toBeCloseTo(0.005 + 0.5, 5);
  expect(tree.margins[spin]).toBeCloseTo(0.005 + 0.05, 5);
  expect(tree.margins[wild]).toBeCloseTo(0.005 + 32 * 0.5 + 2 * 0.5, 3);
  expect(tree.margins[huge]).toBeCloseTo(0.02, 6);
  // A sphere spinning about its own centre does not need a larger box, and travel along z must not widen x.
  const size = (i: number): number[] => { const b = boxOf(tree.aabbs, i); return [0, 1, 2].map((k) => b.hi[k]! - b.lo[k]!); };
  size(spin).forEach((s) => expect(s).toBeCloseTo(1.01, 4));
  expect(size(fast)[0]).toBeCloseTo(1.01, 4);
  expect(size(fast)[2]).toBeCloseTo(1.51, 4);
});

test.each([0, 1, 2, 3, 4, 5, 15, 16, 17, 63, 64, 65, 256, 257, 1024, 1025, 4096, 4100])('structure with %i colliders', async (n) => {
  const r = random(n), m = new SceneMaker();
  if (n === 0) m.body([0, 0, 0]);
  for (let i = 0; i < n; i++) m.solid(inCube(r, 10), randomShape(r, between(r, 0.1, 0.5)), i % 4 === 0 ? 'static' : 'dynamic', {}, { family: i % 3 });
  const { tree } = await build(m);
  expect(tree.leafCount).toBe(nextPow4(n));
  checkStructure(tree);
});

test('a tree that shrinks and grows has no stale nodes', async () => {
  const r = random(8), m = new SceneMaker();
  for (let i = 0; i < 1500; i++) m.solid(inCube(r, 10), randomShape(r, 0.3));
  const { buffers, broadphase } = await build(m);
  for (const n of [300, 299, 64, 1500, 1025]) {
    buffers.paramWords.u[PARAMS.colliderCount] = n;
    buffers.paramWords.u[PARAMS.bvhLeafCount] = nextPow4(n);
    buffers.uploadParams();
    for (let twice = 0; twice < 2; twice++) submit(device, (pass) => broadphase.encodeTree(pass));
    checkStructure(await readTree(device, buffers));
  }
});

test('dead bodies, non-finite bodies and identical centres', async () => {
  const m = new SceneMaker();
  for (let i = 0; i < 300; i++) m.solid([5, 5, 5], { type: 'sphere', radius: 0.5 });
  const { tree } = await build(m, (b) => {
    device.queue.writeBuffer(b.bodies, (7 * BODY_WORDS + BODY.flags) * 4, new Uint32Array([BF.DYNAMIC | BF.DEAD]));
    device.queue.writeBuffer(b.poses, 9 * POSE_WORDS * 4, new Float32Array([NaN, 0, 0, 0]));
    device.queue.writeBuffer(b.poses, 11 * POSE_WORDS * 4, new Float32Array([0, Infinity, 0, 0]));
    device.queue.writeBuffer(b.velocities, 13 * VELOCITY_WORDS * 4, new Float32Array([0, 0, NaN, 0]));
  });
  checkStructure(tree);
  for (const i of [7, 9, 11, 13]) expect(boxOf(tree.aabbs, i).lo[0]).toBeGreaterThan(1e17);
  // They sort last and the root is unaffected.
  expect([...tree.leaves.subarray(296, 300)].sort((a, b) => a - b)).toEqual([7, 9, 11, 13]);
  const root = boxOf(tree.nodes, tree.nodes.length / AABB_WORDS - 1);
  expect(root.lo[0]).toBeCloseTo(4.495, 3);
  expect(root.hi[0]).toBeCloseTo(5.505, 3);
});

/** The walk of pairs_traverse.wgsl in JS, counting visited nodes per leaf. */
function visitsPerLeaf(t: Tree): { mean: number; max: number } {
  const top = Math.round(Math.log2(t.leafCount) / 2);
  const starts = [0];
  for (let l = 0; l < top; l++) starts.push(starts[l]! + t.leafCount / 4 ** l);
  let total = 0, max = 0;
  for (let s = 0; s < t.count; s++) {
    let visits = 0;
    let level = 0, index = s + 1;
    const climb = (): void => { while (level < top && index % 4 === 0) { level++; index /= 4; } };
    climb();
    while (index * 4 ** level < t.count) {
      visits++;
      if (level > 0 && overlap(t.nodes, s, t.nodes, starts[level]! + index)) { level--; index *= 4; continue; }
      index++;
      climb();
    }
    total += visits;
    max = Math.max(max, visits);
  }
  return { mean: total / t.count, max };
}

function boxField(n: number, half: Vec3): SceneMaker {
  const r = random(77), m = new SceneMaker();
  for (let i = 0; i < n; i++) m.solid([between(r, -half[0], half[0]), between(r, -half[1], half[1]), between(r, -half[2], half[2])], { type: 'box', half: [0.25, 0.25, 0.25] });
  return m;
}

test('quality: giants and outliers leave the tree over the small bodies alone', async () => {
  const n = 3000;
  const plain = visitsPerLeaf((await build(boxField(n, [8, 8, 8]))).tree);
  const m = boxField(n, [8, 8, 8]);
  m.solid([0, -9, 0], { type: 'box', half: [50, 0.5, 50] }, 'static');
  m.solid([0, 0, 0], { type: 'sphere', radius: 5 });
  m.solid([1, 2, 3], { type: 'sphere', radius: 6 });
  m.solid([2000, -30000, 500], { type: 'box', half: [0.25, 0.25, 0.25] });
  m.solid([-9000, 4000, 100], { type: 'box', half: [0.25, 0.25, 0.25] });
  const hard = visitsPerLeaf((await build(m)).tree);
  expect(plain.mean).toBeLessThan(50);
  expect(hard.mean).toBeLessThan(plain.mean + 20);
  // The point of the size classes: no single invocation has to walk past thousands of leaves under the floor.
  expect(hard.max).toBeLessThan(200);
});

test('quality: flat and tall scenes do not waste Morton bits', async () => {
  const flat = visitsPerLeaf((await build(boxField(3000, [60, 0.3, 60]))).tree);
  const tall = visitsPerLeaf((await build(boxField(3000, [0.5, 1500, 0.5]))).tree);
  expect(flat.mean).toBeLessThan(30);
  expect(tall.mean).toBeLessThan(15);
});

test('refit follows the poses, covers past motion and leaves margins alone', async () => {
  const m = movingScene(80, 5), { buffers, broadphase, tree } = await build(m);
  // Pretend the solver moved everything by a full step of velocity.
  const poses = buffers.packed.poses.f.slice();
  m.bodies.forEach((b, i) => { for (let k = 0; k < 3; k++) poses[i * POSE_WORDS + k]! += b.linVel[k]! * H; poses[i * POSE_WORDS + 3] = 42; });
  device.queue.writeBuffer(buffers.poses, 0, poses);
  submit(device, (pass) => broadphase.encodeRefit(pass, H));
  const after = await readTree(device, buffers);
  checkStructure(after);
  expect(after.leaves).toEqual(tree.leaves);
  expect(after.margins[0]).toBe(42);
  m.colliders.forEach((c, i) => {
    const b = m.bodies[c.body]!, box = boxOf(after.aabbs, i);
    const now = add(add(b.pos, rotate(b.rot, c.pos)), b.linVel, H), before = add(now, b.linVel, -H);
    for (const p of [now, before]) for (let k = 0; k < 3; k++) {
      expect(p[k]!).toBeGreaterThan(box.lo[k]!);
      expect(p[k]!).toBeLessThan(box.hi[k]!);
    }
  });
});
