// Cloth that bends and feels the air, on the reference solver, against what mechanics says about it.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { Roster } from '../../src/gpu/roster.ts';
import { buildFigure } from '../../src/lab/merge.ts';
import { createRng } from '../../src/math/rng.ts';
import { clothBending, SceneBuilder, type ClothOptions } from '../../src/scene/builder.ts';
import type { SceneDesc, Vec3 } from '../../src/scene/types.ts';
import { AIR, windAt } from '../../src/sim/air.ts';

const G = 9.81;

/** Total height lost at the tip by a heavy strip that is clamped level at one end: B theta'' = q (L - s) cos theta, theta(0) = 0, theta'(L) = 0. */
function elastica(rigidity: number, weight: number, length: number): { drop: number; reach: number } {
  const steps = 4000, ds = length / steps;
  const run = (bend: number): { left: number; drop: number; reach: number } => {
    let theta = 0, kappa = bend, drop = 0, reach = 0;
    for (let i = 0; i < steps; i++) {
      const middle = theta + (kappa * ds) / 2;
      kappa -= ((weight * (length - (i + 0.5) * ds) * Math.cos(middle)) / rigidity) * ds;
      drop += Math.sin(middle) * ds;
      reach += Math.cos(middle) * ds;
      theta = middle + (kappa * ds) / 2;
    }
    return { left: kappa, drop, reach };
  };
  let lo = 0, hi = (weight * length ** 2) / rigidity;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (run(mid).left > 0) hi = mid;
    else lo = mid;
  }
  return run(lo);
}

/** A strip along x whose clamp is halfway between the first two columns. The vertices stand for equal lengths then, the last one up to the free end. */
function strip(columns: number, rigidity: number, density: number, length: number): SceneDesc {
  const b = new SceneBuilder(), d = length / columns, rows = 3;
  const cloth = b.cloth({
    origin: [-d / 2, 0, 0], u: [d, 0, 0], v: [0, 0, d], nx: columns + 1, ny: rows, mass: 1, radius: 0.1 * d, stretch: 400, shear: 200,
    ...clothBending(rigidity, d), bendDamping: 0.05, damping: 0.5, material: b.material({ color: [1, 1, 1] }), pin: (i) => i < 2,
  });
  const scene = b.build();
  for (let j = 0; j < rows; j++) for (let i = 0; i <= columns; i++) scene.bodies[cloth.at(i, j)]!.mass = density * d * d * (j === 1 ? 1 : 0.5);
  return scene;
}

describe('bending', () => {
  for (const [name, load] of [['a little', 0.4], ['a lot', 5]] as const) {
    it(`a clamped strip that sags ${name} takes the shape of the elastica on any grid`, () => {
      const length = 0.5, density = 0.2, weight = density * G, rigidity = (weight * length ** 3) / load;
      const exact = elastica(rigidity, weight, length);
      if (load < 1) expect(exact.drop / ((weight * length ** 4) / (8 * rigidity))).toBeCloseTo(1, 1);   // linear beam theory
      for (const columns of [8, 16]) {
        const scene = strip(columns, rigidity, density, length), world = new CpuWorld(scene, { iterations: 40, linearDamping: 1 });
        for (let t = 0; t < 600; t++) world.step();
        const tip = scene.bodies.length / 3 * 2 - 1, last = world.bodies.position(tip), before = world.bodies.position(tip - 1);
        const drop = -(last[1] + (last[1] - before[1]) / 2);   // the free end is half a step beyond the last vertex
        expect(Math.abs(drop / exact.drop - 1)).toBeLessThan(0.04);
      }
    });
  }

  it('is measured per cell: what a thread or a cell stands for grows with the distance to the next', () => {
    const { bending, twist } = clothBending(2e-3, 0.05, 0.1), b = new SceneBuilder();
    const cloth = b.cloth({
      origin: [0, 0, 0], u: [0.05, 0, 0], v: [0, 0.1, 0], nx: 4, ny: 3, mass: 1, radius: 0.01, stretch: 100, shear: 100, bending, twist, material: b.material({ color: [1, 1, 1] }),
    });
    const { bends, springs } = b.build();
    expect(bends).toHaveLength(2 * 3 + 4 + 3 * 2);
    // The energy of the plate that is bent by x_uu = 0.3, x_vv = 0.2 and x_uv = 0.4 all over: B/2 (0.3^2 + 0.2^2 + 2 0.4^2) times its area, but
    // a thread has no curvature at its two ends, which leaves out half a cell on each side.
    const height = (body: number): number => {
      for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) if (cloth.at(i, j) === body) return 0.15 * (0.05 * i) ** 2 + 0.1 * (0.1 * j) ** 2 + 0.4 * 0.05 * i * 0.1 * j;
      throw new Error('not of this cloth');
    };
    const energy = bends!.reduce((sum, e) => sum + (e.stiffness / 2) * e.bodies.reduce((s, body, c) => s + e.weights[c]! * height(body), 0) ** 2, 0);
    expect(energy).toBeCloseTo(1e-3 * (0.3 ** 2 * 0.1 * 0.2 + 0.2 ** 2 * 0.15 * 0.1 + 2 * 0.4 ** 2 * 0.15 * 0.2), 9);
    // Every element lies on springs between its own vertices.
    for (const e of bends!) for (const k of e.springs) for (const end of [springs[k]!.bodyA, springs[k]!.bodyB]) expect(e.bodies).toContain(end);
  });

  it('ends where the sheet is torn', () => {
    const scene = strip(6, 0.05, 0.2, 0.5), world = new CpuWorld(scene, { iterations: 40 });
    for (let t = 0; t < 60; t++) world.step();
    const cut = scene.springs.flatMap((s, i) => ((scene.bodies[s.bodyA]!.pos[0] < 0.2) === (scene.bodies[s.bodyB]!.pos[0] < 0.2) ? [] : [i]));
    const { springs } = world as unknown as { springs: { broken: boolean }[] };
    for (const i of cut) springs[i]!.broken = true;
    // The loose piece falls as if nothing held it.
    const piece = scene.bodies.flatMap((d, i) => (d.pos[0] > 0.2 ? [i] : []));
    const mean = (of: (body: number) => number): number => piece.reduce((sum, i) => sum + of(i) * scene.bodies[i]!.mass, 0) / piece.reduce((sum, i) => sum + scene.bodies[i]!.mass, 0);
    const y = mean((i) => world.bodies.position(i)[1]), v = mean((i) => world.bodies.v[3 * i + 1]!);
    for (let t = 0; t < 30; t++) world.step();
    expect((mean((i) => world.bodies.position(i)[1]) - y - v * 0.5) / ((-G / 2) * 0.5 ** 2)).toBeCloseTo(1, 1);
  });
});

describe('a description with bend elements', () => {
  const scene = strip(6, 0.05, 0.2, 0.5);

  it('is moved to its place in a figure of the Lab', () => {
    const { scene: both } = buildFigure({
      id: 'x', title: 'x', caption: '', camera: { yaw: 0, pitch: 0 }, variants: [0, 1].map((x) => ({ label: `${x}`, color: '#ffffff', method: 'avbd', offset: [0, 0, x], build: () => ({ scene }) })),
    } as unknown as Parameters<typeof buildFigure>[0]);
    const n = scene.bends!.length, second = both.bends!.slice(n);
    expect(both.bends).toHaveLength(2 * n);
    expect(both.bends!.slice(0, n)).toEqual(scene.bends);
    second.forEach((e, i) => {
      const { bodies, springs } = scene.bends![i]!;
      expect(e.bodies).toEqual(bodies.map((b) => b + scene.bodies.length));
      expect(e.springs).toEqual(springs.map((k) => (k === 0xffffffff ? k : k + scene.springs.length)));
    });
  });

  it('does not count a torn piece as one with the rest because of them', () => {
    const roster = new Roster(scene, scene, 0, 0, []), tip = scene.bodies.length - 1, left = (body: number): boolean => scene.bodies[body]!.pos[0] < 0.2;
    const free = scene.bodies.flatMap((b, i) => (b.motion === 'dynamic' ? [i] : [])), sorted = (list: number[]): number[] => list.toSorted((a, b) => a - b);
    expect(sorted(roster.softPiece(tip))).toEqual(free);
    const torn = new Set(scene.springs.flatMap((s, i) => (left(s.bodyA) === left(s.bodyB) ? [] : [i])));
    expect(sorted(roster.softPiece(tip, torn))).toEqual(free.filter((i) => !left(i)));
    // Bodies that nothing but an element joins belong together, too.
    const { bodies } = strip(6, 0.05, 0.2, 0.5), bends = [{ ...scene.bends![0]!, bodies: [18, 19, 20, 18] as [number, number, number, number], springs: [0xffffffff, 0xffffffff] as [number, number] }];
    expect(sorted(new Roster({ ...scene, bodies, springs: [], bends }, { ...scene, bodies, springs: [], bends }, 0, 0, []).softPiece(20))).toEqual([18, 19, 20]);
  });
});

/** A sheet that feels the air, 0.6 m by 0.4 m, level or upright. */
function sheet(density: number, upright: boolean, over: Partial<ClothOptions> = {}): SceneDesc {
  const b = new SceneBuilder(), d = 0.1;
  b.cloth({
    origin: [0, 0, 0], u: [d, 0, 0], v: upright ? [0, d, 0] : [0, 0, d], nx: 7, ny: 5, mass: density * 0.24, radius: 0.02, stretch: 300, shear: 100, damping: 0.1,
    ...clothBending(1e-3, d), bendDamping: 0.02, material: b.material({ color: [1, 1, 1] }), air: true, ...over,
  });
  return b.build();
}
const mean = (world: CpuWorld, of: ArrayLike<number>, axis: number): number => {
  let sum = 0;
  for (let i = 0; i < world.bodies.count; i++) sum += of[3 * i + axis]! / world.bodies.count;
  return sum;
};

describe('air', () => {
  it('lets a falling sheet reach the speed at which drag carries its weight, at any time step', () => {
    for (const substeps of [1, 4]) {
      const density = 0.2, scene = sheet(density, false);
      // Weight and area in the same proportion everywhere, so that it falls flat.
      scene.bodies.forEach((b, i) => { b.mass = (density * 0.01 * scene.surfaces[0]!.triangles.reduce((n, v) => n + (v === i ? 1 : 0), 0)) / 6; });
      const world = new CpuWorld(scene, { substeps, iterations: 20 });
      for (let t = 0; t < 180; t++) world.step();
      const terminal = Math.sqrt((2 * density * G) / (AIR.pressure * world.params.airDensity));
      expect(mean(world, world.bodies.v, 1) / -terminal).toBeCloseTo(1, 1.7);
    }
  });

  it('never takes energy out of nothing: seen from the air, a sheet only slows down, however light it is', () => {
    const rng = createRng(3);
    for (const density of [1e-4, 0.01, 0.2]) {
      const world = new CpuWorld(sheet(density, true, { stretch: 0, shear: 0, bending: 0, twist: 0 }), { gravity: [0, 0, 0], wind: [0, 0, 0], iterations: 1 });
      const { v } = world.bodies;
      for (let i = 0; i < v.length; i++) v[i] = 20 * rng.gauss();
      let before = world.kineticEnergy();
      for (let t = 0; t < 40; t++) {
        world.step();
        const now = world.kineticEnergy();
        expect(now).toBeLessThanOrEqual(before * (1 + 1e-9));
        before = now;
      }
    }
  });

  it('pushes a plate with the pressure of the wind, and hardly along it', () => {
    const force = (wind: Vec3): Vec3 => {
      const scene = sheet(1, true), world = new CpuWorld(scene, { gravity: [0, 0, 0], wind });
      const { v } = world.bodies;
      (world as unknown as { air: { blow(params: unknown, h: number, time: number): void } }).air.blow(world.params, 1 / 600, 0);
      return [0, 1, 2].map((r) => scene.bodies.reduce((sum, b, i) => sum + b.mass * v[3 * i + r]! * 600, 0)) as Vec3;
    };
    const facing = force([0, 0, 6]), along = force([6, 0, 0]), full = 0.5 * 1.2 * AIR.pressure * 36 * 0.24;
    expect(facing[2] / full).toBeGreaterThan(0.6);     // gusts and eddies on top of the mean
    expect(facing[2] / full).toBeLessThan(1.6);
    expect(Math.abs(along[0]) / full).toBeLessThan(0.06);
  });

  it('is turbulent as the wind is strong, neither thins nor thickens, and has the mean of the wind', () => {
    const wind: Vec3 = [5, 0, 2], drift: Vec3 = [3, 0, 1], rng = createRng(8), at = new Float64Array(3), next = new Float64Array(3);
    const sum = [0, 0, 0], square = [0, 0, 0], n = 20_000;
    let divergence = 0, gradient = 0;
    for (let k = 0; k < n; k++) {
      const p: Vec3 = [rng.range(-50, 50), rng.range(-50, 50), rng.range(-50, 50)], time = rng.range(0, 600);
      windAt(...p, wind, drift, time, at);
      for (let c = 0; c < 3; c++) { sum[c]! += (at[c]! - wind[c]!) / n; square[c]! += (at[c]! - wind[c]!) ** 2 / n; }
      if (k >= 500) continue;
      let div = 0;
      for (let c = 0; c < 3; c++) {
        const q: Vec3 = [...p];
        q[c]! += 1e-4;
        windAt(...q, wind, drift, time, next);
        div += (next[c]! - at[c]!) / 1e-4;
        gradient = Math.max(gradient, Math.abs(next[(c + 1) % 3]! - at[(c + 1) % 3]!) / 1e-4);
      }
      divergence = Math.max(divergence, Math.abs(div));
    }
    const speed = Math.hypot(...wind);
    for (const c of [0, 1, 2]) expect(Math.abs(sum[c]!)).toBeLessThan(0.02 * speed);
    for (const c of [0, 1, 2]) { expect(Math.sqrt(square[c]!) / speed).toBeGreaterThan(0.08); expect(Math.sqrt(square[c]!) / speed).toBeLessThan(0.25); }
    expect(divergence).toBeLessThan(1e-3 * gradient);
    windAt(1, 2, 3, [0, 0, 0], drift, 7, at);
    expect([...at]).toEqual([0, 0, 0]);
  });

  it('lets a flag flutter within bounds, in a breeze and in a storm', () => {
    for (const speed of [4, 25]) {
      const scene = sheet(0.12, true, { pin: (i) => i === 0 }), world = new CpuWorld(scene, { substeps: 2, wind: [speed, 0, 0] });
      let out = 0, most = 0, stir = 0;
      for (let t = 0; t < 360; t++) {
        world.step();
        for (let i = 0; i < world.bodies.count; i++) {
          const p = world.bodies.position(i);
          expect(Math.hypot(p[0], p[1] - 0.2, p[2])).toBeLessThan(0.85);
          most = Math.max(most, Math.hypot(...world.bodies.v.subarray(3 * i, 3 * i + 3)));
        }
        if (t > 180) { out += mean(world, world.bodies.x, 0) / 179; stir += Math.sqrt(world.kineticEnergy() / (0.06 * 0.24)) / 179; }
      }
      expect(out).toBeGreaterThan(speed > 10 ? 0.24 : 0.12);
      expect(most).toBeLessThan(3 * speed);
      expect(stir).toBeGreaterThan(0.05);
    }
  });
});
