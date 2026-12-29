// Cylinders and hulls under gravity, on the reference solver.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import * as Q from '../../src/math/quat.ts';
import { createRng } from '../../src/math/rng.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { Vec3 } from '../../src/scene/types.ts';

const at = (w: CpuWorld, i: number): Vec3 => w.bodies.position(i);
const speed = (w: CpuWorld, i: number): number => Math.hypot(...w.bodies.v.subarray(3 * i, 3 * i + 3)) + 0.2 * Math.hypot(...w.bodies.w.subarray(3 * i, 3 * i + 3));
const axisOf = (w: CpuWorld, i: number): Vec3 => Q.rotate([...w.bodies.q.subarray(4 * i, 4 * i + 4)] as [number, number, number, number], [0, 1, 0]);
const run = (w: CpuWorld, ticks: number): void => { for (let i = 0; i < ticks; i++) w.step(); };
const lying = Q.fromAxisAngle([1, 0, 0], Math.PI / 2);

describe('standing', () => {
  it.each([[0.5, 0.5], [0.3, 0.02], [0.012, 0.001], [0.1, 0.8]])('a cylinder of radius %d and half length %d stays on its cap', (r, h) => {
    const b = new SceneBuilder();
    b.ground();
    const c = b.cylinder(r, h, { at: [0, h + 0.2 * r, 0], rot: Q.fromAxisAngle([0, 1, 0], 0.7) }), w = new CpuWorld(b.build());
    run(w, 240);
    expect(axisOf(w, c)[1]).toBeGreaterThan(0.9999);
    expect(Math.abs(at(w, c)[1] - h)).toBeLessThan(0.004);
    expect(speed(w, c)).toBeLessThan(2e-3);
  });

  it('towers of coins, drums and blocks of stone stand', () => {
    const b = new SceneBuilder(), rng = createRng(4);
    b.ground();
    const tops: { body: number; x: number; y: number; count: number }[] = [];
    const wedge: Vec3[] = [[-0.3, -0.1, -0.2], [0.3, -0.1, -0.2], [-0.3, -0.1, 0.2], [0.3, -0.1, 0.2], [-0.2, 0.1, -0.2], [0.25, 0.1, -0.15], [-0.25, 0.1, 0.15], [0.2, 0.1, 0.2]];
    [(p: Vec3) => b.cylinder(0.2, 0.02, { at: p, rot: Q.fromAxisAngle([0, 1, 0], rng.range(0, 6)) }), (p: Vec3) => b.cylinder(0.25, 0.1, { at: p }), (p: Vec3) => b.hull(wedge, { at: p })].forEach((make, k) => {
      const h = k === 0 ? 0.02 : 0.1, count = k === 0 ? 20 : 8;
      let body = 0;
      for (let i = 0; i < count; i++) body = make([2 * k, h + 2 * i * h, 0]);
      tops.push({ body, x: 2 * k, y: b.position(body)[1], count });
    });
    const w = new CpuWorld(b.build());
    run(w, 300);
    for (const { body, x, y, count } of tops) {
      expect(Math.hypot(at(w, body)[0] - x, at(w, body)[2])).toBeLessThan(0.05);
      // Every joint gives by the slop and a little more; a tower of boxes of this weight sinks exactly as far.
      expect(at(w, body)[1]).toBeGreaterThan(y - 0.0036 * count);
      expect(speed(w, body)).toBeLessThan(0.02);
    }
  });

  it('a pile of rubble comes to rest without anything sinking in', () => {
    const b = new SceneBuilder(), rng = createRng(8);
    b.ground();
    const stones = Array.from({ length: 24 }, (_, i) => {
      const n = 8 + rng.int(10), points = Array.from({ length: n }, (): Vec3 => { const p: Vec3 = [rng.gauss(), rng.gauss(), rng.gauss()], l = Math.hypot(...p); return [(0.2 * p[0]) / l, (0.15 * p[1]) / l, (0.2 * p[2]) / l]; });
      return b.hull(points, { at: [rng.range(-0.3, 0.3), 0.3 + 0.2 * i, rng.range(-0.3, 0.3)], friction: 0.7 });
    });
    const w = new CpuWorld(b.build());
    run(w, 480);
    const speeds = stones.map((i) => speed(w, i)).sort((x, y) => x - y);
    expect(speeds[20]!).toBeLessThan(0.05);
    for (const i of stones) expect(at(w, i)[1]).toBeGreaterThan(0.03);
  });
});

describe('rolling', () => {
  it.each(['plane', 'box', 'hull'])('a barrel rolls on a %s as smoothly as a capsule', (kind) => {
    const b = new SceneBuilder(), r = 0.3, v = 2;
    if (kind === 'plane') b.ground();
    if (kind === 'box') b.box([10, 0.5, 3], { at: [0, -0.5, 0], motion: 'static' });
    if (kind === 'hull') b.hull([[-10, 0, -3], [10, 0, -3], [-10, 0, 3], [10, 0, 3], [0, -1, 0]], { at: [0, 0, 0], motion: 'static' });
    const c = b.cylinder(r, 0.4, { at: [0, r, 0], rot: lying, vel: [v, 0, 0], spin: [0, 0, -v / r] });
    const twin = b.capsule(r, 0.4, { at: [0, r, 1.5], rot: lying, vel: [v, 0, 0], spin: [0, 0, -v / r] }), w = new CpuWorld(b.build());
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 180; i++) { w.step(); const apart = at(w, c)[1] - at(w, twin)[1]; lo = Math.min(lo, apart); hi = Math.max(hi, apart); }
    expect(hi - lo).toBeLessThan(5e-5);
    expect(w.bodies.v[3 * c]! / w.bodies.v[3 * twin]!).toBeCloseTo(1, 1);
    expect(w.bodies.v[3 * c]).toBeGreaterThan(0.9 * v);
    expect(Math.abs(at(w, c)[2])).toBeLessThan(0.01);
  });

  it('down a slope it gains two thirds of what sliding would give', () => {
    const b = new SceneBuilder(), tilt = 0.2, r = 0.25, q = Q.fromAxisAngle([0, 0, 1], -tilt);
    b.box([20, 0.5, 2], { at: Q.rotate(q, [0, -0.5, 0]), rot: q, motion: 'static', friction: 0.8 });
    const c = b.cylinder(r, 0.3, { at: Q.rotate(q, [-8, r, 0]), rot: Q.mul(q, lying), friction: 0.8 }), w = new CpuWorld(b.build());
    run(w, 120);
    const v = Math.hypot(w.bodies.v[3 * c]!, w.bodies.v[3 * c + 1]!);
    expect(v / ((2 / 3) * 9.81 * Math.sin(tilt) * 2)).toBeCloseTo(1, 1);
  });

  it('a coin on its edge rolls, falls over and comes to rest flat', () => {
    const b = new SceneBuilder(), r = 0.2;
    b.ground();
    const tip = Q.mul(Q.fromAxisAngle([1, 0, 0], 0.15), lying);
    const c = b.cylinder(r, 0.012, { at: [0, r + 0.002, 0], rot: tip, vel: [1, 0, 0], spin: [0, 0, -1 / r], density: 8000, friction: 0.4 }), w = new CpuWorld(b.build());
    run(w, 60);
    expect(at(w, c)[0]).toBeGreaterThan(0.3);
    run(w, 840);
    expect(Math.abs(axisOf(w, c)[1])).toBeGreaterThan(0.999);
    expect(speed(w, c)).toBeLessThan(0.01);
    expect(Math.abs(at(w, c)[1] - 0.012)).toBeLessThan(0.004);
  });
});
