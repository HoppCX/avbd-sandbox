// The two dual baselines against closed-form answers. They have to be right on ordinary scenes, or their failures in the
// paper's comparisons would be ours and not the method's.
import { describe, expect, it } from 'vitest';
import type { RowInfo } from '../../src/cpu/world.ts';
import { SiWorld } from '../../src/cpu/si.ts';
import { XpbdWorld } from '../../src/cpu/xpbd.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { Quat, SceneDesc, SolverParams, Vec3 } from '../../src/scene/types.ts';

const G = 9.81;
const DT = 1 / 60;

type Solver = SiWorld | XpbdWorld;

const SOLVERS: { name: string; make: (scene: SceneDesc, params?: Partial<SolverParams>) => Solver }[] = [
  { name: 'sequential impulse, 20 iterations', make: (s, p) => new SiWorld(s, { iterations: 20, angularDamping: 0, ...p }) },
  { name: 'XPBD, 20 substeps', make: (s, p) => new XpbdWorld(s, { substeps: 20, iterations: 1, angularDamping: 0, ...p }) },
];

const run = (w: Solver, seconds: number, each?: (tick: number) => void): void => {
  for (let i = 1; i <= Math.round(seconds / DT); i++) {
    w.step();
    each?.(i);
  }
};
const position = (w: Solver, body: number): Vec3 => [w.bodies.x[3 * body]!, w.bodies.x[3 * body + 1]!, w.bodies.x[3 * body + 2]!];
const speed = (w: Solver, body: number): number => Math.hypot(w.bodies.v[3 * body]!, w.bodies.v[3 * body + 1]!, w.bodies.v[3 * body + 2]!);
const rows = (w: Solver): RowInfo[] => {
  const all: RowInfo[] = [];
  w.visitRows((r) => all.push({ ...r }));
  return all;
};
/** Rotation of a body about z, for bodies that started unrotated and turn about z only. */
const turnZ = (w: Solver, body: number): number => 2 * Math.atan2(w.bodies.q[4 * body + 2]!, w.bodies.q[4 * body + 3]!);

describe.each(SOLVERS)('$name', ({ make }) => {
  it('falls freely as semi-implicit Euler does', () => {
    const b = new SceneBuilder();
    const ball = b.sphere(0.2, { at: [0, 10, 0], vel: [1, 0, 0] });
    const w = make(b.build(), { substeps: 1 });
    run(w, 1);
    const [x, y] = position(w, ball);
    expect(x).toBeCloseTo(1, 9);
    expect(y).toBeCloseTo(10 - (G * DT * DT * 60 * 61) / 2, 9);
  });

  it.each([0.2, 0.5, 0.8])('stops a sliding block with friction %s after v^2 / (2 mu g)', (mu) => {
    const b = new SceneBuilder();
    b.ground({ friction: mu });
    const block = b.box([0.3, 0.2, 0.3], { at: [0, 0.2, 0], vel: [4, 0, 0], friction: mu });
    const w = make(b.build());
    run(w, 3);
    const expected = 16 / (2 * mu * G);
    expect(Math.abs(position(w, block)[0] / expected - 1)).toBeLessThan(0.04);
    expect(speed(w, block)).toBeLessThan(0.01);
  });

  it.each([
    { mu: 0.5, slides: false },
    { mu: 0.3, slides: true },
  ])('on a slope of tan 0.4, a block with friction $mu slides: $slides', ({ mu, slides }) => {
    const angle = Math.atan(0.4);
    const rot: Quat = [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
    const up: Vec3 = [-Math.sin(angle), Math.cos(angle), 0];
    const b = new SceneBuilder();
    b.box([20, 0.5, 2], { at: [0, 0, 0], rot, motion: 'static', friction: mu });
    const block = b.box([0.3, 0.1, 0.3], { at: [up[0] * 0.6, up[1] * 0.6, 0], rot, friction: mu });
    const w = make(b.build());
    const start = position(w, block);
    run(w, 2);
    const [x, y] = position(w, block);
    const travelled = Math.hypot(x - start[0], y - start[1]);
    if (slides) {
      // a = g (sin - mu cos), over 2 s.
      const expected = 0.5 * G * (Math.sin(angle) - mu * Math.cos(angle)) * 4;
      expect(Math.abs(travelled / expected - 1)).toBeLessThan(0.08);
    } else expect(travelled).toBeLessThan(0.01);
  });

  it('keeps a stack of ten equal boxes standing still', { timeout: 60_000 }, () => {
    const b = new SceneBuilder();
    b.ground();
    const boxes = Array.from({ length: 10 }, (_, i) => b.box([0.5, 0.5, 0.5], { at: [0, i + 0.5, 0], mass: 1 }));
    const w = make(b.build());
    run(w, 10);
    let drift = 0;
    let fastest = 0;
    for (const i of boxes) {
      drift = Math.max(drift, Math.hypot(position(w, i)[0], position(w, i)[2]));
      fastest = Math.max(fastest, speed(w, i));
    }
    expect(position(w, boxes[9]!)[1]).toBeGreaterThan(9.45);
    expect(drift).toBeLessThan(0.01);
    expect(fastest).toBeLessThan(0.02);
    expect(w.maxPenetration()).toBeLessThan(0.006);
  });

  it('carries a weight on the contact forces the ground has to supply', () => {
    const b = new SceneBuilder();
    b.ground();
    b.box([0.5, 0.5, 0.5], { at: [0, 0.5, 0], mass: 3 });
    const w = make(b.build());
    run(w, 1);
    const normal = rows(w).filter((r) => r.kind === 'contact' && r.row % 3 === 0).reduce((sum, r) => sum + r.lambda, 0);
    expect(normal / (3 * G)).toBeCloseTo(1, 1);
  });

  it('stretches a spring by m g / k and reports that force', () => {
    const b = new SceneBuilder();
    const weight = b.sphere(0.1, { at: [0, 4, 0], mass: 2 });
    b.spring(b.anchorBody(), [0, 5, 0], weight, [0, 4, 0], { stiffness: 200, damping: 30 });
    const w = make(b.build());
    run(w, 4);
    expect(4 - position(w, weight)[1]).toBeCloseTo((2 * G) / 200, 3);
    const spring = rows(w).find((r) => r.kind === 'spring')!;
    expect(Math.abs(spring.lambda) / (2 * G)).toBeCloseTo(1, 2);
    expect(spring.error).toBeCloseTo((2 * G) / 200, 3);
  });

  it('gives a joint of finite stiffness k the stretch m g / k', () => {
    const b = new SceneBuilder();
    const weight = b.sphere(0.1, { at: [0, 4, 0], mass: 1 });
    b.ball(b.anchorBody(), weight, [0, 4.5, 0], { stiffness: 100 });
    const w = make(b.build(), { linearDamping: 3 });
    run(w, 6);
    expect(4 - position(w, weight)[1]).toBeCloseTo(G / 100, 2);
  });

  it('lets a rope go slack and stops it at its length', () => {
    const b = new SceneBuilder();
    const weight = b.sphere(0.1, { at: [0, 4.5, 0], mass: 1 });
    b.rope(b.anchorBody(), [0, 5, 0], weight, [0, 4.5, 0], { rest: 1 });
    const w = make(b.build());
    run(w, 0.1);
    expect(4.5 - position(w, weight)[1]).toBeGreaterThan(0.02);
    run(w, 2);
    expect(position(w, weight)[1]).toBeCloseTo(4, 2);
  });

  it('swings a small pendulum with the period of a compound pendulum and keeps the joint closed', () => {
    const [length, radius, angle] = [1, 0.1, 0.1];
    const b = new SceneBuilder();
    const bob = b.sphere(radius, { at: [length * Math.sin(angle), 3 - length * Math.cos(angle), 0], mass: 1 });
    b.ball(b.anchorBody(), bob, [0, 3, 0]);
    const w = make(b.build());
    const crossings: number[] = [];
    let before = position(w, bob)[0];
    run(w, 7, (tick) => {
      const x = position(w, bob)[0];
      if (before > 0 && x <= 0) crossings.push((tick - x / (x - before)) * DT);
      before = x;
    });
    const period = 2 * Math.PI * Math.sqrt((length * length + 0.4 * radius * radius) / (G * length));
    expect((crossings[2]! - crossings[0]!) / 2).toBeCloseTo(period, 1);
    expect(w.jointError().max).toBeLessThan(2e-3);
  });

  it('turns a hinge about its axis only, up to its limit', () => {
    const b = new SceneBuilder();
    // A horizontal bar hinged about z at its left end, so that gravity turns it clockwise.
    const bar = b.box([0.5, 0.05, 0.05], { at: [0.5, 3, 0], mass: 1 });
    b.hinge(b.anchorBody(), bar, [0, 3, 0], [0, 0, 1], { limit: [-0.6, 0.6] });
    const w = make(b.build());
    run(w, 3);
    expect(turnZ(w, bar)).toBeCloseTo(-0.6, 2);
    expect(Math.abs(w.bodies.q[4 * bar]!) + Math.abs(w.bodies.q[4 * bar + 1]!)).toBeLessThan(1e-3);
    expect(w.jointError().max).toBeLessThan(2e-3);
  });

  it('runs a motor at its speed, and stalls it when the load exceeds its torque', () => {
    const scene = (maxTorque: number): SceneDesc => {
      const b = new SceneBuilder();
      const bar = b.box([0.5, 0.05, 0.05], { at: [0.5, 3, 0], mass: 1 });
      b.hinge(b.anchorBody(), bar, [0, 3, 0], [0, 0, 1], { motor: { speed: 2, maxTorque } });
      return b.build();
    };
    const strong = make(scene(100));
    run(strong, 1);
    expect(Math.max(...[0, 1].map((i) => strong.bodies.w[3 * i + 2]!))).toBeCloseTo(2, 1);
    // Holding the bar level needs m g L / 2 = 4.9 N m.
    const weak = make(scene(2));
    run(weak, 1);
    expect(Math.min(...[0, 1].map((i) => turnZ(weak, i)))).toBeLessThan(-0.5);
  });

  it('holds a welded cantilever level', () => {
    const b = new SceneBuilder();
    const beam = b.box([0.5, 0.05, 0.05], { at: [0.5, 3, 0], mass: 1 });
    b.weld(b.anchorBody(), beam, [0, 3, 0]);
    const w = make(b.build());
    run(w, 3);
    expect(Math.abs(turnZ(w, beam))).toBeLessThan(0.02);
    expect(position(w, beam)[1]).toBeCloseTo(3, 2);
    const moment = rows(w).filter((r) => r.kind === 'joint' && r.row >= 3).reduce((sum, r) => sum + r.lambda * r.lambda, 0);
    expect(Math.sqrt(moment)).toBeCloseTo(G * 0.5, 0);
  });

  it('keeps a slider on its axis and inside its travel', () => {
    const b = new SceneBuilder();
    const block = b.box([0.1, 0.1, 0.1], { at: [0, 3, 0], mass: 1 });
    b.slider(b.anchorBody(), block, [0, 3, 0], [0, 1, 0], { limit: [-1, 1] });
    const w = make(b.build());
    run(w, 2);
    const [x, y, z] = position(w, block);
    expect(y).toBeCloseTo(2, 2);
    expect(Math.hypot(x, z)).toBeLessThan(1e-4);
  });

  it('breaks a joint that carries more than it may, and no other', () => {
    const scene = (breakForce: number): SceneDesc => {
      const b = new SceneBuilder();
      const weight = b.sphere(0.1, { at: [0, 4, 0], mass: 1 });
      b.ball(b.anchorBody(), weight, [0, 5, 0], { breakForce });
      return b.build();
    };
    const holds = make(scene(2 * G));
    run(holds, 1);
    expect(holds.isJointBroken(0)).toBe(false);
    const breaks = make(scene(0.5 * G));
    run(breaks, 1);
    expect(breaks.isJointBroken(0)).toBe(true);
    expect(position(breaks, 0)[1] + position(breaks, 1)[1]).toBeLessThan(2);
  });

  it('takes new parameters between steps', () => {
    const b = new SceneBuilder();
    const ball = b.sphere(0.2, { at: [0, 10, 0] });
    const w = make(b.build());
    w.setParams({ gravity: [0, 0, 0] });
    run(w, 1);
    expect(position(w, ball)[1]).toBe(10);
  });
});
