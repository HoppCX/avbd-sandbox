import { expect, test } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { createRng } from '../../src/math/rng.ts';
import { outside as depthOutside } from '../../src/cpu/triangle.ts';
import type { Solid } from '../../src/cpu/solid.ts';
import { ownsCorner, solidTriangles } from '../../src/scene/mesh.ts';
import { SceneBuilder, type ClothOptions } from '../../src/scene/builder.ts';
import type { SceneDesc, Vec3 } from '../../src/scene/types.ts';
import * as quat from '../../src/math/quat.ts';

function sheet(b: SceneBuilder, n: number, over: Partial<ClothOptions> = {}): (i: number, j: number) => number {
  const step = 1.4 / (n - 1);
  return b.cloth({
    origin: [-0.7, 1, -0.7], u: [step, 0, 0], v: [0, 0, step], nx: n, ny: n, mass: 0.6, radius: 0.006, stretch: 4000, shear: 1000, bend: 20, damping: 0.1, friction: 0.5,
    material: b.material({ color: [1, 1, 1] }), solid: true, ...over,
  }).at;
}
const corners = (n: number) => (i: number, j: number): boolean => (i === 0 || i === n - 1) && (j === 0 || j === n - 1);
const height = (w: CpuWorld, body: number): number => w.bodies.x[3 * body + 1]!;
const wedge = (size: number): Vec3[] => [-0.5, 0.5].flatMap((z): Vec3[] => [[-0.5 * size, 0, z * size], [0.5 * size, 0, z * size], [-0.5 * size, 0.6 * size, z * size]]);
const steps = (w: CpuWorld, n: number): CpuWorld => { for (let i = 0; i < n; i++) w.step(); return w; };

test('every edge of a sheet has one owner, every corner too, and its rim no neighbour', () => {
  const b = new SceneBuilder();
  sheet(b, 4);
  const m = solidTriangles(b.build());
  expect(m.count).toBe(18);
  expect([...m.twins].filter((t) => t === 0xffffffff)).toHaveLength(12);
  m.twins.forEach((other, i) => { if (other !== 0xffffffff) expect([...m.twins.subarray(3 * other, 3 * other + 3)]).toContain(Math.floor(i / 3)); });
  const torn = new Uint8Array(18), owners = (): number[] => {
    const n = Array.from({ length: 16 }, () => 0);
    for (let t = 0; t < 18; t++) for (let k = 0; k < 3; k++) if (!torn[t] && ownsCorner(m, torn, t, k)) n[m.corners[3 * t + k]!]!++;
    return n;
  };
  expect(owners()).toEqual(Array.from({ length: 16 }, () => 1));
  // Others take over from the torn ones.
  for (const t of [0, 1, 6, 9]) torn[t] = 1;
  expect(owners()).toEqual(Array.from({ length: 16 }, (_, body) => ([...m.corners].some((c, i) => c === body && !torn[Math.floor(i / 3)]) ? 1 : 0)));
});

test.each([['ball', 0], ['box', 1], ['capsule', 2], ['cylinder', 3], ['hull', 4]] as const)('a coarse sheet holds a %s smaller than its cells', (_, kind) => {
  const b = new SceneBuilder(), bodies: number[] = [];
  b.ground();
  sheet(b, 15, { pin: corners(15) });
  for (let i = 0; i < 3; i++) {
    const o = { at: [0.25 - 0.25 * i, 1.12, 0.03 + 0.13 * i] as Vec3, rot: quat.fromEuler(0.3 + i, 0.4, 0.2), density: 1000 };
    bodies.push(kind === 0 ? b.sphere(0.03, o) : kind === 1 ? b.box([0.03, 0.03, 0.03], o) : kind === 2 ? b.capsule(0.02, 0.08, o) : kind === 3 ? b.cylinder(0.03, 0.02, o) : b.hull(wedge(0.05), o));
  }
  const w = steps(new CpuWorld(b.build()), 240);
  for (const body of bodies) expect(height(w, body)).toBeGreaterThan(0.6);
});

test.each(['a lying barrel', 'a standing barrel', 'a coin', 'a wedge', 'a stone'])('%s lies on a sheet, and nothing of the two is inside the other', (what) => {
  const b = new SceneBuilder(), n = 21, at = sheet(b, n, { pin: corners(n), stretch: 12_000, shear: 3000 });
  const o = { at: [0.05, 1.25, 0.03] as Vec3, density: 200 }, lying = { ...o, rot: quat.fromEuler(Math.PI / 2, 0.4, 0) }, rng = createRng(5);
  const pebble = Array.from({ length: 20 }, (): Vec3 => [rng.range(-0.18, 0.18), rng.range(-0.1, 0.1), rng.range(-0.15, 0.15)]);
  const body = what === 'a lying barrel' ? b.cylinder(0.14, 0.2, lying) : what === 'a standing barrel' ? b.cylinder(0.14, 0.2, o) : what === 'a coin' ? b.cylinder(0.15, 0.02, { ...o, density: 2000 })
    : what === 'a wedge' ? b.hull(wedge(0.35), o) : b.hull(pebble, o);
  const w = new CpuWorld(b.build(), {}), { colliders } = w.contacts as unknown as { colliders: (Solid & { body: number })[] }, solid = colliders.find((c) => c.body === body)!;
  let deepest = 0, settled = 0;
  for (let i = 0; i < 400; i++) {
    w.step();
    if (i < 60 || i % 10 > 0) continue;
    // Every corner of the sheet, and the middle of every edge along its threads and across.
    for (let j = 0; j < n; j++) {
      for (let k = 0; k < n; k++) {
        for (const [dj, dk] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
          if (j + dj >= n || k + dk >= n) continue;
          const [p, q] = [w.bodies.position(at(j, k)), w.bodies.position(at(j + dj, k + dk))], middle = p.map((x, d) => (x + q[d]!) / 2) as Vec3;
          const depth = 0.006 - depthOutside(solid, ...middle);
          deepest = Math.max(deepest, depth);
          if (i > 350) settled = Math.max(settled, depth);
        }
      }
    }
  }
  expect(height(w, body)).toBeGreaterThan(0.6);
  // As deep as a box gets when it lands.
  expect(deepest).toBeLessThan(0.015);
  expect(settled).toBeLessThan(0.006);
});

test('a ball at 20 m/s does not go through', () => {
  const b = new SceneBuilder();
  const at = sheet(b, 15, { pin: corners(15) });
  const ball = b.sphere(0.03, { at: [0.05, 2, 0.03], density: 1000 });
  const w = new CpuWorld(b.build());
  w.setBodyVelocity(ball, [0, -20, 0]);
  let least = Infinity;
  for (let i = 0; i < 120; i++) { w.step(); least = Math.min(least, height(w, ball) - Math.min(...[4, 5, 6, 7, 8, 9, 10].map((k) => height(w, at(k, k))))); }
  expect(least).toBeGreaterThan(-0.02);   // never below the lowest part of the sheet around it
});

test('contacts with triangles keep the momentum', () => {
  // Soft threads, which are solved to the end: what threads that are not still lack is another matter.
  const b = new SceneBuilder();
  sheet(b, 7, { stretch: 300, shear: 100 });
  const box = b.box([0.05, 0.05, 0.05], { at: [0.04, 1.12, 0.05], rot: quat.fromEuler(0.5, 0.6, 0.1), density: 800 });
  const w = new CpuWorld(b.build(), { gravity: [0, 0, 0], iterations: 30, angularDamping: 0 });
  w.setBodyVelocity(box, [0.4, -3, 0.2]);
  const before = w.linearMomentum(), turn = w.angularMomentum();
  let touched = 0;
  for (let n = 0; n < 20; n++) {
    w.step();
    for (let i = 0; i < w.contacts.count; i++) if (w.contacts.manifolds[i]!.triangle >= 0) touched++;
  }
  expect(touched).toBeGreaterThan(0);
  const size = Math.hypot(...before);
  w.linearMomentum().forEach((p, k) => expect(Math.abs(p - before[k]!)).toBeLessThan(0.01 * size));
  w.angularMomentum().forEach((l, k) => expect(Math.abs(l - turn[k]!)).toBeLessThan(0.02 * size));
});

function overRail(self: boolean): { scene: SceneDesc; gap: (w: CpuWorld) => number } {
  const b = new SceneBuilder();
  b.capsule(0.03, 1, { at: [0, 0.85, 0], rot: quat.fromEuler(0, Math.PI / 2, 0), motion: 'static' });
  const at = sheet(b, 17, { radius: 0.008, stretch: 3000, shear: 800, bend: 5, self });
  return { scene: b.build(), gap: (w) => Math.min(...Array.from({ length: 17 }, (_, j) => w.bodies.x[3 * at(16, j)]! - w.bodies.x[3 * at(0, j)]!)) };
}

test('the halves of a cloth that hangs over a rail meet and do not pass through each other', () => {
  const least = ({ scene, gap }: ReturnType<typeof overRail>): number => {
    const w = new CpuWorld(scene);
    let min = Infinity;
    for (let i = 0; i < 70; i++) { w.step(); min = Math.min(min, gap(w)); }
    return min;
  };
  expect(least(overRail(false))).toBeLessThan(-0.8);
  expect(least(overRail(true))).toBeGreaterThan(0.005);
});

test('a box pushed into the face of a soft body between its vertices comes out where it went in', () => {
  const b = new SceneBuilder();
  b.ground();
  const material = b.material({ color: [1, 1, 1] });
  b.softBox({ center: [0, 0.3, 0], size: [0.6, 0.6, 0.6], cells: [2, 2, 2], density: 200, mu: 20_000, lambda: 60_000, damping: 0.02, radius: 0.02, material, solid: true });
  const peg = b.box([0.04, 0.12, 0.04], { at: [0.15, 0.76, 0.14], density: 700 });
  const w = new CpuWorld(b.build());
  w.setBodyVelocity(peg, [0, -2, 0]);
  steps(w, 120);
  expect(height(w, peg)).toBeGreaterThan(0.6);
});

test('a cloth pulled away under a plate drags it by friction and does not push it', () => {
  const b = new SceneBuilder(), speed = 8, n = 41, step = 0.03;
  b.box([0.5, 0.05, 2], { at: [0, -0.05, 0], motion: 'static', friction: 0.4 });
  const cloth = b.cloth({
    origin: [-0.15, 0.003, -0.6], u: [step, 0, 0], v: [0, 0, step], nx: 11, ny: n, mass: 0.1, radius: 0.003, stretch: 1500, shear: 60, damping: 0.02, friction: 0.1,
    material: b.material({ color: [1, 1, 1] }), solid: true,
  });
  const plate = b.box([0.08, 0.009, 0.08], { at: [0, 0.015, 0], mass: 0.5, friction: 0.4 });
  const w = new CpuWorld(b.build(), { substeps: 2, iterations: 8, contactSlop: 0.0005 });
  steps(w, 5);
  let drag = 0;
  for (let i = 0; i < 10; i++) {
    for (let j = 0; j < n; j++) for (let k = 0; k < 11; k++) w.setBodyVelocity(cloth.at(k, j), [0, 0, speed]);
    w.step();
    drag = Math.max(drag, w.bodies.v[3 * plate + 2]!);
  }
  // Friction of 0.2 has given it mu g t after the 0.17 s; the rims of the cloth, at the same height, nothing.
  expect(drag).toBeGreaterThan(0.1);
  expect(drag).toBeLessThan(0.2 * 9.81 * (10 / 60) * 1.15);
  expect(height(w, plate)).toBeLessThan(0.02);
});

test('a rod in the hem does not touch the cloth of its own family, which touches itself', () => {
  const b = new SceneBuilder(), cloth = sheet(b, 7, { family: 5, self: true });
  b.capsule(0.02, 0.5, { at: [0, 1.01, 0.05], rot: quat.fromEuler(0, 0, Math.PI / 2), family: 5 });
  const w = steps(new CpuWorld(b.build()), 1);
  expect(cloth(0, 0)).toBeGreaterThanOrEqual(0);
  expect(w.contacts.count).toBe(0);
});

test('a sheet gives back no more than it got, and carries at once what is laid on it', () => {
  const all = (i: number, j: number): boolean => i === 0 || j === 0 || i === 20 || j === 20;
  for (const params of [{}, { substeps: 4, iterations: 5 }]) {
    const b = new SceneBuilder();
    sheet(b, 21, { pin: all });
    const ball = b.sphere(0.15, { at: [0.05, 1.2, 0.03], density: 1000 }), w = new CpuWorld(b.build(), { ...params, gravity: [0, 0, 0] });
    w.setBodyVelocity(ball, [0, -5, 0]);
    let back = 0;
    for (let i = 0; i < 90; i++) { w.step(); back = Math.max(back, w.bodies.v[3 * ball + 1]!); }
    expect(back).toBeGreaterThan(2);
    expect(back).toBeLessThan(4.8);
  }
  const b = new SceneBuilder();
  sheet(b, 21, { pin: all });
  const box = b.box([0.1, 0.1, 0.1], { at: [0.05, 1.107, 0], mass: 10 }), w = new CpuWorld(b.build());
  let low = Infinity, fast = 0;
  for (let i = 0; i < 240; i++) {
    w.step();
    low = Math.min(low, height(w, box));
    if (i > 200) fast = Math.max(fast, Math.hypot(...w.bodies.v.subarray(3 * box, 3 * box + 3)));
  }
  // Threads that start softly and grow stiffer let it sink by 0.88 m, and threw it higher than it had been.
  expect(low).toBeGreaterThan(0.8);
  expect(fast).toBeLessThan(0.05);
});
