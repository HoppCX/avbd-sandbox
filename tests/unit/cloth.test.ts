// Cloth that bends and feels the air, on the reference solver, against what mechanics says about it.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { clothBending, SceneBuilder } from '../../src/scene/builder.ts';
import type { SceneDesc } from '../../src/scene/types.ts';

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
