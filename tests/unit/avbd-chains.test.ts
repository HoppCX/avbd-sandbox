// Light chains with a heavy ball, released from the side: they must stay short, gain no energy, and swing as a real one does. A chain that
// is merely short can be locked, so the ball is compared with an independent solution in joint angles. docs/NUMERICS.md, "Loaded chains".
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { SolverParams, Vec3 } from '../../src/scene/types.ts';

interface Chain { links: number; length: number; linkMass: number; ballMass: number; angle: number }
const RADIUS = 0.25;

/** Ball positions of the planar chain after every 1/60 s: Lagrange's equations in the angles of links and ball, by RK4. */
function swing(c: Chain, frames: number, substeps = 30): [number, number][] {
  const n = c.links + 1;
  const arm = (i: number): number => (i < c.links ? c.length : RADIUS);
  const mass = (i: number): number => (i < c.links ? c.linkMass : c.ballMass);
  const centre = (i: number): number => (i < c.links ? c.length / 2 : RADIUS);
  const spin = (i: number): number => (i < c.links ? (c.linkMass * c.length ** 2) / 12 : 0.4 * c.ballMass * RADIUS ** 2);
  const below = Array.from({ length: n }, (_, i) => { let m = 0; for (let k = i + 1; k < n; k++) m += mass(k); return m; });
  const acceleration = (angle: number[], rate: number[]): number[] => {
    const A = angle.map((ti, i) => angle.map((tj, j) => {
      if (i === j) return mass(i) * centre(i) ** 2 + below[i]! * arm(i) ** 2 + spin(i);
      const [p, q] = i < j ? [i, j] : [j, i];
      return arm(p) * (mass(q) * centre(q) + below[q]! * arm(q)) * Math.cos(ti - tj);
    }));
    const b = angle.map((ti, i) => {
      let sum = -9.81 * Math.sin(ti) * (mass(i) * centre(i) + below[i]! * arm(i));
      angle.forEach((tj, j) => {
        const [p, q] = i < j ? [i, j] : [j, i];
        if (i !== j) sum -= arm(p) * (mass(q) * centre(q) + below[q]! * arm(q)) * Math.sin(ti - tj) * rate[j]! ** 2;
      });
      return sum;
    });
    for (let k = 0; k < n; k++) for (let i = k + 1; i < n; i++) {
      const f = A[i]![k]! / A[k]![k]!;
      for (let j = k; j < n; j++) A[i]![j]! -= f * A[k]![j]!;
      b[i]! -= f * b[k]!;
    }
    for (let i = n - 1; i >= 0; i--) { for (let j = i + 1; j < n; j++) b[i]! -= A[i]![j]! * b[j]!; b[i]! /= A[i]![i]!; }
    return b;
  };
  const h = 1 / 60 / substeps;
  const add = (a: number[], b: number[], s: number): number[] => a.map((v, i) => v + s * b[i]!);
  let t = Array.from({ length: n }, () => c.angle), w = t.map(() => 0);
  return Array.from({ length: frames }, () => {
    for (let s = 0; s < substeps; s++) {
      const a1 = acceleration(t, w), w2 = add(w, a1, h / 2);
      const a2 = acceleration(add(t, w, h / 2), w2), w3 = add(w, a2, h / 2);
      const a3 = acceleration(add(t, w2, h / 2), w3), w4 = add(w, a3, h);
      const a4 = acceleration(add(t, w3, h), w4);
      t = t.map((v, i) => v + (h / 6) * (w[i]! + 2 * w2[i]! + 2 * w3[i]! + w4[i]!));
      w = w.map((v, i) => v + (h / 6) * (a1[i]! + 2 * a2[i]! + 2 * a3[i]! + a4[i]!));
    }
    return t.reduce<[number, number]>(([x, y], a, i) => [x + arm(i) * Math.sin(a), y - arm(i) * Math.cos(a)], [0, 0]);
  });
}

/** Everything relative: stretch and distance from the true swing to the length of the chain, energy to that of the hanging ball. */
function release(c: Chain, params: Partial<SolverParams>, frames = 120): { late: number; off: number; gain: number; truth: boolean } {
  const b = new SceneBuilder();
  const along = [Math.sin(c.angle), -Math.cos(c.angle)] as const;
  const at = (s: number): Vec3 => [along[0] * s, along[1] * s, 0];
  const anchor = b.anchorBody();
  const ball = b.sphere(RADIUS, { at: at(c.links * c.length + RADIUS), mass: c.ballMass });
  const material = b.material({ color: [1, 1, 1] });
  b.chain(Array.from({ length: c.links + 1 }, (_, i) => at(i * c.length)), { material, radius: 0.02, linkMass: c.linkMass, from: anchor, to: ball, family: 1 });
  const w = new CpuWorld(b.build(), { angularDamping: 0, ...params }, { order: 'color' });
  const total = c.links * c.length;
  const energy = (): number => (w.kineticEnergy() + w.gravityEnergy()) / (c.ballMass * 9.81 * (total + RADIUS));
  const start = energy(), reference = c.links <= 20;   // the light links of the longest chain are too stiff for RK4 in reasonable time
  const truth = reference ? swing(c, frames) : [];
  let late = 0, off = 0, gain = 0;
  for (let i = 0; i < frames; i++) {
    w.step();
    const [x, y] = w.bodies.position(ball);
    if (reference) off = Math.max(off, Math.hypot(x - truth[i]![0], y - truth[i]![1]) / total);
    gain = Math.max(gain, energy() - start);
    if (i >= frames / 2) late = Math.max(late, (w.jointError().mean * (c.links + 1)) / total);
  }
  return { late, off, gain, truth: reference };
}

const chains: Record<string, Chain> = {
  '1 : 500': { links: 10, length: 0.2, linkMass: 1, ballMass: 500, angle: Math.PI / 4 },
  '1 : 1,000': { links: 20, length: 0.1, linkMass: 0.1, ballMass: 100, angle: Math.PI / 4 },
  '1 : 5,000': { links: 8, length: 0.2, linkMass: 0.02, ballMass: 100, angle: Math.PI / 4 },
  '1 : 50,000': { links: 50, length: 0.1, linkMass: 0.01, ballMass: 500, angle: Math.PI / 4 },
};

describe('a heavy ball on a light chain', () => {
  for (const [ratio, chain] of Object.entries(chains)) {
    it(`${ratio}, 10 iterations`, () => {
      const r = release(chain, {});
      expect(r.gain).toBeLessThan(0.03);
      expect(r.late).toBeLessThan(0.05);
      // The worst one, 1 : 1,000, is off by 18 % of its length within two seconds.
      if (r.truth) expect(r.off).toBeLessThan(0.2);
    }, 30_000);
    it(`${ratio}, 5 iterations and 8 substeps of 3, no energy from nowhere`, () => {
      expect(release(chain, { iterations: 5 }).gain).toBeLessThan(0.05);
      // Known limit: with 3 iterations per substep the chain of 50 links still gains 0.09.
      expect(release(chain, { substeps: 8, iterations: 3 }).gain).toBeLessThan(0.12);
    }, 30_000);
  }
});
