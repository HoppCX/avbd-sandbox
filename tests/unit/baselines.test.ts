// The dual baselines against exact solutions, conservation laws and published numbers, one level below the scenes of xpbd-si.test.ts: a comparison
// with them is worth something only if they fail for the reasons the literature gives, and by the amount it gives.
import { describe, expect, it } from 'vitest';
import { SiWorld } from '../../src/cpu/si.ts';
import { CpuWorld, type RowInfo } from '../../src/cpu/world.ts';
import { XpbdWorld } from '../../src/cpu/xpbd.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { SceneDesc, SolverParams, Vec3 } from '../../src/scene/types.ts';

const G = 9.81;
const DT = 1 / 60;
type Solver = SiWorld | XpbdWorld;
type Make = (scene: SceneDesc, params?: Partial<SolverParams>) => Solver;

const SOLVERS: { name: string; make: Make }[] = [
  { name: 'sequential impulse', make: (s, p) => new SiWorld(s, { iterations: 1, angularDamping: 0, ...p }) },
  { name: 'XPBD', make: (s, p) => new XpbdWorld(s, { iterations: 1, angularDamping: 0, ...p }) },
];

const run = (w: { step(): void }, ticks: number, each?: () => void): void => {
  for (let i = 0; i < ticks; i++) {
    w.step();
    each?.();
  }
};

/** Linear momentum, angular momentum about the origin, and kinetic energy, for bodies whose inertia is that of a ball. */
function motion(w: Solver): { p: Vec3; l: Vec3; energy: number } {
  const { x, v, w: spin, mass, inertia, count } = w.bodies;
  const p: Vec3 = [0, 0, 0], l: Vec3 = [0, 0, 0];
  let energy = 0;
  for (let i = 0; i < count; i++) {
    const m = mass[i]!, o = 3 * i;
    for (let k = 0; k < 3; k++) {
      const a = o + ((k + 1) % 3), b = o + ((k + 2) % 3);
      p[k]! += m * v[o + k]!;
      l[k]! += m * (x[a]! * v[b]! - x[b]! * v[a]!) + inertia[o + k]! * spin[o + k]!;
      energy += (m * v[o + k]! ** 2 + inertia[o + k]! * spin[o + k]! ** 2) / 2;
    }
  }
  return { p, l, energy };
}

describe.each(SOLVERS)('$name', ({ make }) => {
  it.each([{ damping: 0 }, { damping: 12 }])('takes a damped spring through exactly the steps of implicit Euler, damping $damping', ({ damping }) => {
    const [m, k] = [2, 5000];
    const b = new SceneBuilder();
    const weight = b.sphere(0.1, { at: [0, 3.7, 0], mass: m });
    b.spring(b.anchorBody(), [0, 5, 0], weight, [0, 3.7, 0], { rest: 1, stiffness: k, damping });
    const w = make(b.build());
    let stretch = 0.3, speed = 0;
    run(w, 40, () => {
      speed = (speed + DT * (G - (k / m) * stretch)) / (1 + (DT * (damping + DT * k)) / m);
      stretch += DT * speed;
      expect(4 - w.bodies.x[3 * weight + 1]!).toBeCloseTo(stretch, 9);
    });
  });

  it('closes a gap between two bodies exactly, each moving by its share of the mass', () => {
    const b = new SceneBuilder();
    const light = b.particle(0.1, 1, { at: [0, 0, 0], vel: [-3, 0, 0] }), heavy = b.particle(0.1, 4, { at: [1, 0, 0], vel: [2, 0, 0] });
    b.rod(light, [0, 0, 0], heavy, [1, 0, 0]);
    const w = make(b.build(), { gravity: [0, 0, 0] });
    w.step();
    // Both take the velocity of their common centre of mass.
    for (const i of [light, heavy]) expect(w.bodies.v[3 * i]).toBeCloseTo((4 * 2 - 3) / 5, 9);
    expect(w.bodies.x[3 * heavy]! - w.bodies.x[3 * light]!).toBeCloseTo(1, 9);
  });

  /** Two balls joined off their centres, spinning freely: everything the joint does is internal. */
  const tumbling = (substeps: number): Solver => {
    const b = new SceneBuilder();
    const first = b.sphere(0.3, { at: [-0.5, 0, 0], mass: 1, vel: [0, 2, 0.5], spin: [1, 0, 3], family: 1 });
    const second = b.sphere(0.3, { at: [0.5, 0, 0], mass: 3, vel: [0, -1, 0], family: 1 });
    b.ball(first, second, [0.1, 0.1, 0]);
    return make(b.build(), { gravity: [0, 0, 0], substeps, iterations: 4 });
  };

  it('keeps the momentum of two jointed bodies, and their angular momentum in proportion to the substep', () => {
    const drift = [10, 40].map((substeps) => {
      const w = tumbling(substeps), start = motion(w);
      run(w, 60);
      const end = motion(w);
      for (let k = 0; k < 3; k++) expect(end.p[k]).toBeCloseTo(start.p[k]!, 9);
      return Math.hypot(...end.l.map((l, k) => l - start.l[k]!)) / Math.hypot(...start.l);
    });
    expect(drift[0]).toBeLessThan(0.02);
    expect(drift[1]).toBeLessThan(0.35 * drift[0]!);
  });

  it('gains no energy at a joint', () => {
    const w = tumbling(20);
    // The first step makes the velocities agree at the joint.
    w.step();
    let before = motion(w).energy;
    run(w, 120, () => {
      const { energy } = motion(w);
      expect(energy).toBeLessThan(before * 1.0005);
      before = energy;
    });
  });

  it('converges to the exact swing of a compound pendulum, in first order', () => {
    const [length, radius, angle, seconds] = [1, 0.3, 1, 2];
    // theta'' = -g l sin(theta) / (l^2 + 2/5 r^2), Runge-Kutta.
    const pull = (theta: number): number => (-G * length * Math.sin(theta)) / (length ** 2 + 0.4 * radius ** 2);
    let theta: number = angle, omega = 0;
    const n = 20_000, h = seconds / n;
    for (let i = 0; i < n; i++) {
      const k1 = [omega, pull(theta)] as const, k2 = [omega + (h / 2) * k1[1], pull(theta + (h / 2) * k1[0])] as const;
      const k3 = [omega + (h / 2) * k2[1], pull(theta + (h / 2) * k2[0])] as const, k4 = [omega + h * k3[1], pull(theta + h * k3[0])] as const;
      theta += (h / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
      omega += (h / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    }
    const errors = [10, 20, 40].map((substeps) => {
      const b = new SceneBuilder();
      const bob = b.sphere(radius, { at: [length * Math.sin(angle), 3 - length * Math.cos(angle), 0], mass: 1 });
      b.ball(b.anchorBody(), bob, [0, 3, 0]);
      const w = make(b.build(), { substeps });
      run(w, seconds / DT);
      return Math.abs(Math.atan2(w.bodies.x[3 * bob]!, 3 - w.bodies.x[3 * bob + 1]!) - theta);
    });
    expect(errors[2]).toBeLessThan(0.01);
    for (const i of [1, 2]) expect(errors[i - 1]! / errors[i]!).toBeGreaterThan(1.8);
  });
});

// Every sweep works off one share m / M of the load's motion, so n sweeps let it sag by N (M / m) g h^2 / n, and twice that at the lowest point.
it.each(SOLVERS)('$name holds a loaded chain better in proportion to its sweeps', ({ make }) => {
  for (const iterations of [40, 160]) {
    const b = new SceneBuilder();
    const points = Array.from({ length: 11 }, (_, i): Vec3 => [0, -0.2 * i, 0]);
    const ball = b.sphere(0.2, { at: [0, -2.2, 0], mass: 100 });
    b.chain(points, { radius: 0.02, linkMass: 0.1, material: b.material({ color: [1, 1, 1] }), from: b.anchorBody(), to: ball, family: 1 });
    const w = make(b.build(), { iterations });
    let most = 0;
    run(w, 90, () => (most = Math.max(most, -2.2 - w.bodies.x[3 * ball + 1]!)));
    const ratio = most / ((2 * 10 * 1000 * G * DT * DT) / iterations);
    expect(ratio).toBeGreaterThan(0.85);
    expect(ratio).toBeLessThan(1.02);
  }
});

/** Links of mass m on rods of length `length`, hanging still, the last of mass `load`. Returns the largest sag of the last one, metres. */
function sag(links: number, length: number, m: number, load: number, seconds: number, params: Partial<SolverParams>): number {
  const b = new SceneBuilder();
  let above = b.anchorBody();
  for (let i = 1; i <= links; i++) {
    const link = b.particle(0.001, i === links ? load : m, { at: [0, -i * length, 0] });
    b.rod(above, [0, (1 - i) * length, 0], link, [0, -i * length, 0]);
    above = link;
  }
  const w = new XpbdWorld(b.build(), params);
  let most = 0;
  run(w, Math.round(seconds / DT), () => (most = Math.max(most, -links * length - w.bodies.x[3 * above + 1]!)));
  return most;
}

describe('XPBD under a heavy load', () => {
  // A sweep forgets the tension, so in every substep each link is pulled out of place by the load's F h^2 / m. The chain is a spring of
  // stiffness m / (N h^2), N being the number of light links, and a load that is let go sinks twice as far as it would hang.
  it.each([10, 20, 40])('gives way by N (M / m) g h^2 however long its links are, %i substeps', (substeps) => {
    const h = DT / substeps, hanging = 20 * 10_000 * G * h * h, period = 2 * Math.PI * Math.sqrt(20 * 10_000) * h;
    for (const length of [0.1, 5]) expect(sag(21, length, 1, 10_000, 0.6 * period, { substeps, iterations: 1 }) / (2 * hanging)).toBeCloseTo(1, 2);
  });

  it('holds a hundred times better with 100 substeps than with 100 iterations, as published', { timeout: 30_000 }, () => {
    // Macklin et al., "Small Steps in Physics Simulation" (2019), Sec. 6.1: 20 particles, 1 cm apart, 1 : 100,000. Errors of 322.1 m and 3.2 m.
    const substeps = sag(20, 0.01, 1, 1e5, 1, { substeps: 100, iterations: 1 });
    const iterations = sag(20, 0.01, 1, 1e5, 9, { substeps: 1, iterations: 100 });
    expect(iterations / substeps).toBeGreaterThan(322.1 / 3.2 / 1.1);
    expect(iterations / substeps).toBeLessThan((322.1 / 3.2) * 1.1);
    expect(substeps).toBeLessThan(3.2);
  });
});

describe('AVBD with one unit of stiffness for the scene', () => {
  const weight = (mass: number): { scene: SceneDesc; body: number } => {
    const b = new SceneBuilder();
    const body = b.sphere(0.1, { at: [0, 4, 0], mass });
    b.ball(b.anchorBody(), body, [0, 4, 0]);
    return { scene: b.build(), body };
  };
  const vertical = (w: CpuWorld): RowInfo => {
    let found: RowInfo | null = null;
    w.visitRows((r) => { if (r.kind === 'joint' && r.row === 1) found = { ...r }; });
    return found!;
  };

  it('follows Eq. 11, 12 and 19 of the paper by hand', () => {
    const [mass, unit, kStart, beta, gamma, alpha] = [3, 500, 2, 40, 0.9, 0.8];
    const w = new CpuWorld(weight(mass).scene, { iterations: 1, kStart, beta, gamma, alpha }, { stiffnessUnit: unit });
    // One body on a hard point constraint: the minimum of m / (2 h^2) (x - y)^2 + k / 2 (x - alpha x0)^2 + lambda x.
    let x = 0, v = 0, k = 0, lambda = 0;
    for (let i = 0; i < 5; i++) {
      const inertia = mass / (DT * DT), y = x + DT * v - DT * DT * G, held = alpha * x;
      k = Math.max(kStart * unit, gamma * k);
      lambda *= alpha * gamma;
      const next = (inertia * y + k * held - lambda) / (inertia + k), C = next - held;
      lambda += k * C;
      k += beta * unit * Math.abs(C);
      v = (next - x) / DT;
      x = next;
      w.step();
      const row = vertical(w);
      expect(Math.abs(row.error)).toBeCloseTo(-x, 12);
      expect(Math.abs(row.lambda) / -lambda).toBeCloseTo(1, 9);
      expect(row.k / k).toBeCloseTo(1, 9);
    }
  });

  it('depends on the masses, which the default does not', () => {
    const after = (mass: number, unit?: number): number => {
      const { scene, body } = weight(mass), w = new CpuWorld(scene, {}, { stiffnessUnit: unit });
      w.step();
      return w.bodies.x[3 * body + 1]! - 4;
    };
    expect(after(1, 100) / after(100, 100)).toBeLessThan(0.9);
    expect(after(1, 100) / after(100, 10_000)).toBeCloseTo(1, 9);
    expect(after(1) / after(100)).toBeCloseTo(1, 9);
  });
});
