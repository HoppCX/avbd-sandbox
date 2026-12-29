import { expect, test } from 'vitest';
import { CONTACT_STRIDE, C0, RB } from '../../src/cpu/contacts.ts';
import { CpuWorld } from '../../src/cpu/world.ts';
import type { Engine } from '../../src/gpu/engine.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { CNT, CONTACT, CONTACT_WORDS, MANIFOLD, MANIFOLD_WORDS, TRIANGLE_BIT } from '../../src/gpu/layout.ts';
import type { GpuWorld } from '../../src/gpu/world.ts';
import { createRng } from '../../src/math/rng.ts';
import * as quat from '../../src/math/quat.ts';
import { SceneBuilder, type ClothOptions } from '../../src/scene/builder.ts';
import type { SceneDesc, Vec3 } from '../../src/scene/types.ts';
import { guardDevice, makeWorld, run, snapshot, testGpu } from './worldRig.ts';

guardDevice();

interface Touch { key: string; n: Vec3; depths: number[]; weights: number[] }

/** Contacts with triangles of the latest substep, in a fixed order. */
async function gpuTouches(world: GpuWorld): Promise<Touch[]> {
  const { device } = await testGpu(), { engine } = world as unknown as { engine: Engine };
  const count = new Uint32Array(await readBuffer(device, engine.buffers.counters))[CNT.MANIFOLDS]!;
  const bytes = await readBuffer(device, engine.buffers.manifolds[engine.slot], 0, Math.max(1, count) * MANIFOLD_WORDS * 4), f = new Float32Array(bytes), u = new Uint32Array(bytes);
  const out: Touch[] = [];
  for (let m = 0; m < count; m++) {
    const at = m * MANIFOLD_WORDS, b = u[at + MANIFOLD.colliderB]!;
    if (b >>> 29 !== 1) continue;
    const contacts = Array.from({ length: u[at + MANIFOLD.count]! }, (_, c) => at + MANIFOLD.contacts + c * CONTACT_WORDS);
    out.push({
      key: `${u[at + MANIFOLD.colliderA]}:${b & ~TRIANGLE_BIT}`, n: [...f.subarray(at + MANIFOLD.n, at + MANIFOLD.n + 3)] as Vec3,
      depths: contacts.map((o) => f[o + CONTACT.c0]!), weights: contacts.flatMap((o) => [...f.subarray(o + CONTACT.rB, o + CONTACT.rB + 3)]),
    });
  }
  return out.sort((p, q) => (p.key < q.key ? -1 : 1));
}

/** The planes of a scene come after its solids, so that both solvers count colliders alike. */
function cpuTouches(world: CpuWorld): Touch[] {
  const { manifolds, count } = world.contacts;
  return manifolds.slice(0, count).filter((m) => m.triangle >= 0).map((m) => {
    const contacts = Array.from({ length: m.count }, (_, c) => c * CONTACT_STRIDE);
    return { key: `${m.colliderA}:${m.triangle}`, n: Array.from(m.basis.subarray(0, 3)) as Vec3, depths: contacts.map((o) => m.c[o + C0]!), weights: contacts.flatMap((o) => Array.from(m.c.subarray(o + RB, o + RB + 3))) };
  }).sort((p, q) => (p.key < q.key ? -1 : 1));
}

function sheet(b: SceneBuilder, n: number, over: Partial<ClothOptions> = {}): void {
  const step = 1.4 / (n - 1);
  b.cloth({
    origin: [-0.7, 1, -0.7], u: [step, 0, 0], v: [0, 0, step], nx: n, ny: n, mass: 0.6, radius: 0.006, stretch: 3000, shear: 800, bend: 10, damping: 0.1, friction: 0.5,
    material: b.material({ color: [1, 1, 1] }), solid: true, ...over,
  });
}

test('finds the same contacts with triangles as the reference', async () => {
  const b = new SceneBuilder(), rng = createRng(7);
  const bump = (p: Vec3): Vec3 => [p[0], p[1] + 0.06 * Math.sin(9 * p[0]) * Math.cos(7 * p[2]), p[2]];
  sheet(b, 11, { drape: bump });
  for (let i = 0; i < 120; i++) {
    const x = rng.range(-0.6, 0.6), z = rng.range(-0.6, 0.6), at: Vec3 = [x, bump([x, 1, z])[1] + rng.range(-0.05, 0.08), z];
    const options = { at, rot: quat.fromEuler(rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)), density: 300, family: 77 };
    if (i % 5 === 0) b.sphere(rng.range(0.02, 0.05), options);
    else if (i % 5 === 1) b.box([rng.range(0.02, 0.06), rng.range(0.02, 0.05), 0.03], options);
    else if (i % 5 === 2) b.capsule(0.02, rng.range(0.02, 0.09), options);
    else if (i % 5 === 3) b.cylinder(rng.range(0.03, 0.09), rng.range(0.02, 0.09), options);
    else b.hull(Array.from({ length: 12 }, (): Vec3 => [rng.range(-0.07, 0.07), rng.range(-0.05, 0.05), rng.range(-0.07, 0.07)]), options);
  }
  const scene = b.build(), params = { gravity: [0, 0, 0] as Vec3 };
  const cpu = new CpuWorld(scene, params, { precision: 'f32' }), gpu = await makeWorld(scene, params);
  cpu.step();
  await run(gpu, 1);
  const wanted = cpuTouches(cpu), found = await gpuTouches(gpu);
  expect(wanted.length).toBeGreaterThan(90);
  const near = (t: Touch): boolean => t.depths.some((d) => d > -0.002);   // no gap: the solvers differ in how far they look ahead
  const at = new Map(found.map((t) => [t.key, t]));
  let compared = 0;
  for (const w of wanted.filter(near)) {
    const g = at.get(w.key);
    expect(g, w.key).toBeDefined();
    expect(Math.abs(Math.max(...w.depths) - Math.max(...g!.depths)), w.key).toBeLessThan(1e-5);
    if (w.n[0] * g!.n[0] + w.n[1] * g!.n[1] + w.n[2] * g!.n[2] < 0.999 || w.depths.length !== g!.depths.length) continue;   // two candidates equally deep
    w.weights.forEach((x, i) => expect(Math.abs(x - g!.weights[i]!), w.key).toBeLessThan(3e-3));
    compared++;
  }
  expect(compared).toBeGreaterThan(0.95 * wanted.filter(near).length);
  const known = new Set(wanted.map((t) => t.key));
  for (const g of found.filter(near)) expect(known.has(g.key), g.key).toBe(true);
}, 120_000);

const catching = (): SceneDesc => {
  const b = new SceneBuilder();
  b.ground();
  sheet(b, 11, { pin: (i, j) => (i === 0 || i === 10) && (j === 0 || j === 10) });
  b.sphere(0.03, { at: [-0.35, 1.2, 0.03], density: 1000 });
  b.box([0.03, 0.03, 0.03], { at: [0.07, 1.2, 0.07], rot: quat.fromEuler(0.3, 0.2, 0.5), density: 1000 });
  b.capsule(0.02, 0.07, { at: [0.33, 1.2, 0.21], rot: quat.fromEuler(1.2, 0.2, 0.5), density: 1000 });
  return b.build();
};

test('a coarse sheet catches what is smaller than its cells, as the reference does', async () => {
  const scene = catching(), cpu = new CpuWorld(scene, {}, { precision: 'f32' }), gpu = await makeWorld(scene);
  const things = [scene.bodies.length - 3, scene.bodies.length - 2, scene.bodies.length - 1];
  for (let i = 0; i < 16; i++) cpu.step();
  await run(gpu, 16);
  // Just after they have landed. Which of two points a capsule touches first soon makes a difference of centimetres on a taut sheet.
  const landed = await snapshot(gpu);
  for (const k of things) for (let d = 0; d < 3; d++) expect(Math.abs(landed.pos(k)[d]! - cpu.bodies.x[3 * k + d]!)).toBeLessThan(0.02);
  await run(gpu, 14);
  const now = await snapshot(gpu);
  for (const k of things) expect(now.pos(k)[1]).toBeGreaterThan(0.7);
}, 240_000);

test('a cloth that falls over a rail does not pass through itself', async () => {
  const b = new SceneBuilder();
  b.capsule(0.03, 1, { at: [0, 0.85, 0], rot: quat.fromEuler(0, Math.PI / 2, 0), motion: 'static' });
  sheet(b, 17, { self: true, bend: 5, radius: 0.008 });
  const scene = b.build(), gpu = await makeWorld(scene), cpu = new CpuWorld(scene, {}, { precision: 'f32' });
  // The two halves swing against each other below the rail. Without contacts they would be 0.9 m past each other by now.
  await run(gpu, 38);
  for (let i = 0; i < 38; i++) cpu.step();
  const now = await snapshot(gpu), touching = (list: Touch[]): number => list.filter((t) => t.depths.some((d) => d > -0.002)).length;
  const at = (i: number, j: number): number => 1 + j * 17 + i;
  const gap = (x: (body: number) => number): number => Math.min(...Array.from({ length: 17 }, (_, j) => x(at(16, j)) - x(at(0, j))));
  expect(gap((i) => cpu.bodies.x[3 * i]!)).toBeGreaterThan(-0.01);
  expect(gap((i) => now.pos(i)[0])).toBeGreaterThan(-0.01);
  expect(touching(await gpuTouches(gpu))).toBeGreaterThan(0.3 * touching(cpuTouches(cpu)));
}, 300_000);
