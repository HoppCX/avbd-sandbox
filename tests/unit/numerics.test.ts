// Properties behind the choices in docs/NUMERICS.md: rest, friction, energy, precision and the optional variants.
import { describe, expect, it } from 'vitest';
import { gyroscopicStep } from '../../src/cpu/gyro.ts';
import { realArray, solveLdlt } from '../../src/cpu/linalg.ts';
import { CpuWorld } from '../../src/cpu/world.ts';
import * as Q from '../../src/math/quat.ts';
import { createRng } from '../../src/math/rng.ts';
import type { SceneDesc, SolverParams, Vec3 } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import { addBody, addBox, addCollider, addGround, addSphere, emptyScene, pendulum, slidingBlocks, stack } from './avbd-scenes.ts';

const speed = (w: CpuWorld): number => Math.max(...Array.from(w.bodies.v, Math.abs));
const run = (w: CpuWorld, steps: number, each?: () => void): CpuWorld => {
  for (let i = 0; i < steps; i++) {
    w.step();
    each?.();
  }
  return w;
};
/** Tenth-of-a-millimetre offsets. Perfect symmetry hides instabilities that any real scene has. */
function shaken(scene: SceneDesc): SceneDesc {
  scene.bodies.forEach((b, i) => {
    if (b.motion !== 'dynamic') return;
    b.pos[0] += 1e-4 * Math.sin(7 * i);
    b.pos[2] += 1e-4 * Math.cos(5 * i);
  });
  return scene;
}
const energy = (w: CpuWorld): number => w.gravityEnergy() + w.kineticEnergy();

describe('LDL^T', () => {
  it('solves random positive definite systems of size 3 and 6, reading only the lower triangle', () => {
    const rng = createRng(1);
    for (const n of [3, 6]) {
      for (let trial = 0; trial < 50; trial++) {
        const B = Array.from({ length: n * n }, () => rng.gauss());
        const A = Array.from({ length: n * n }, (_, k) => {
          const [r, c] = [Math.floor(k / n), k % n];
          let s = r === c ? 0.1 : 0;
          for (let j = 0; j < n; j++) s += B[r * n + j] * B[c * n + j];
          return s;
        });
        const x = Array.from({ length: n }, () => rng.gauss());
        const f = realArray('f64', n);
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) f[r] += A[r * n + c] * x[c];
        const H = realArray('f64', n * n);
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) H[r * n + c] = c <= r ? A[r * n + c] : NaN;
        expect(solveLdlt(H, n, n, f)).toBe(true);
        x.forEach((v, i) => expect(f[i]).toBeCloseTo(v, 6));
      }
    }
  });
  it('refuses an indefinite matrix', () => {
    expect(solveLdlt(Float64Array.of(1, 0, 2, 1), 2, 2, Float64Array.of(1, 1))).toBe(false);
  });
});

describe('gyroscopic step', () => {
  it('keeps energy and |L|, and is reversible', () => {
    const J = [0.1, 0.5, 0.42] as const;
    const w = Float64Array.of(1, 2, 6);
    const norm = (): number => Math.hypot(J[0] * w[0], J[1] * w[1], J[2] * w[2]);
    const rot = (): number => J[0] * w[0] ** 2 + J[1] * w[1] ** 2 + J[2] * w[2] ** 2;
    const [L, E] = [norm(), rot()];
    for (let i = 0; i < 3000; i++) {
      gyroscopicStep(...J, 1 / 60, w);
      expect(Math.abs(norm() / L - 1)).toBeLessThan(0.03);
      expect(rot()).toBeLessThanOrEqual(E * (1 + 1e-12));
    }
    // Started close to the unstable axis, at 6 rad/s: 50 s of tumbling cost 6%.
    expect(rot()).toBeGreaterThan(0.93 * E);
    const small = Float64Array.of(0.3, 0.4, 0.5);
    gyroscopicStep(...J, 1 / 60, small);
    gyroscopicStep(...J, -1 / 60, small);
    [0.3, 0.4, 0.5].forEach((v, i) => expect(small[i]).toBeCloseTo(v, 6));
  });
  it('never adds energy, however large the step', () => {
    const rng = createRng(4);
    for (let i = 0; i < 500; i++) {
      const w = Float64Array.of(200 * rng.gauss(), 200 * rng.gauss(), 200 * rng.gauss());
      const J = [0.01, 1, 0.99] as const;
      const e = (): number => J[0] * w[0] ** 2 + J[1] * w[1] ** 2 + J[2] * w[2] ** 2;
      const before = e();
      gyroscopicStep(...J, 1 / 60, w);
      expect(e()).toBeLessThanOrEqual(before * (1 + 1e-9));
    }
  });
});

describe('rest', () => {
  it('a single box sinks to the slop and lies still', () => {
    const s = emptyScene();
    addGround(s);
    addBox(s, [0, 0.5, 0], [0.5, 0.5, 0.5], 7);
    const w = run(new CpuWorld(s), 900);
    expect(w.maxPenetration()).toBeCloseTo(DEFAULT_PARAMS.contactSlop, 4);
    expect(speed(w)).toBeLessThan(1e-5);
    let weight = 0;
    w.visitRows((r) => (weight += r.row % 3 === 0 ? r.lambda : 0));
    expect(weight).toBeCloseTo(7 * 9.81, 3);
  });
  for (const precision of ['f64', 'f32'] as const) {
    it(`a shaken stack of ten calms down and stays calm, ${precision}`, () => {
      const w = new CpuWorld(shaken(stack(10)), {}, { order: 'color', precision });
      run(w, 900);
      let fastest = 0;
      run(w, 300, () => (fastest = Math.max(fastest, speed(w))));
      expect(fastest).toBeLessThan(5e-4);
      expect(w.bodies.x[31]).toBeGreaterThan(9.5 - 0.03);
      expect(w.maxPenetration()).toBeLessThan(0.004);
    });
  }
  it('contacts with alpha = 0.95 rock a stack under a heavy load ever harder, the default does not', () => {
    const late = (contactAlpha: number): number => {
      const scene = stack(5);
      addBox(scene, [0, 5.5, 0], [0.5, 0.5, 0.5], 100);
      const w = run(new CpuWorld(shaken(scene), { contactAlpha }, { order: 'color' }), 1140);
      let fastest = 0;
      run(w, 60, () => (fastest = Math.max(fastest, speed(w))));
      return fastest;
    };
    expect(late(DEFAULT_PARAMS.contactAlpha)).toBeLessThan(1e-3);
    expect(late(0.95)).toBeGreaterThan(0.1);
  });
  it('masses do not matter: the same stack in grams and in tonnes', () => {
    const height = (mass: number): number => {
      const s = emptyScene();
      addGround(s);
      for (let i = 0; i < 5; i++) addBox(s, [0, 0.5 + i, 0], [0.5, 0.5, 0.5], mass);
      return run(new CpuWorld(s), 200).bodies.x[16];
    };
    expect(height(1e-3)).toBeCloseTo(height(1), 9);
    expect(height(1e4)).toBeCloseTo(height(1), 9);
  });
});

describe('friction', () => {
  const onSlope = (angle: number, mu: number, params: Partial<SolverParams> = {}): (seconds: number) => number => {
    const s = emptyScene();
    const q = Q.fromAxisAngle([0, 0, 1], -angle);
    const f = { frictionStatic: mu, frictionDynamic: mu };
    addGround(s, f, q);
    addBox(s, Q.rotate(q, [0, 0.498, 0]), [0.5, 0.5, 0.5], 10, { rot: q }, f);
    const w = run(new CpuWorld(s, params), 60);
    const start = w.bodies.position(1);
    return (seconds) => {
      run(w, 60 * seconds);
      return Math.hypot(...w.bodies.position(1).map((x, i) => x - start[i]));
    };
  };
  it('holds a box on a slope below the friction angle without creep', () => {
    // tan 0.5 = 0.546 < 0.6
    expect(onSlope(0.5, 0.6)(20)).toBeLessThan(2e-3);
  });
  it('lets it slide with g (sin - mu cos) above', () => {
    const a = 9.81 * (Math.sin(0.7) - 0.6 * Math.cos(0.7));
    // Implicit Euler from rest covers h^2 a n (n + 1) / 2 in n steps. Measured from step 60 to step 180.
    const exact = (a / 3600) * ((180 * 181) / 2 - (60 * 61) / 2);
    expect(onSlope(0.7, 0.6)(2) / exact).toBeGreaterThan(0.99);
    expect(onSlope(0.7, 0.6)(2) / exact).toBeLessThan(1.01);
  });
  it('needs more to start than to keep moving when mu_s > mu_d', () => {
    const push = (v: number): number => {
      const s = emptyScene();
      const q = Q.fromAxisAngle([0, 0, 1], -0.5);
      const f = { frictionStatic: 0.7, frictionDynamic: 0.3 };
      addGround(s, f, q);
      addBox(s, Q.rotate(q, [0, 0.498, 0]), [0.5, 0.5, 0.5], 10, { rot: q, linVel: Q.rotate(q, [v, 0, 0]) }, f);
      return Math.hypot(...run(new CpuWorld(s), 120).bodies.v.slice(3, 6));
    };
    expect(push(0)).toBeLessThan(1e-3);
    expect(push(1)).toBeGreaterThan(4);
  });
  it('acts the same in every direction', () => {
    const slide = (angle: number): number => {
      const s = emptyScene();
      addGround(s, { frictionStatic: 0.4, frictionDynamic: 0.4 });
      const q = Q.fromAxisAngle([0, 1, 0], angle);
      addBox(s, [0, 0.498, 0], [0.5, 0.5, 0.5], 1, { rot: q, linVel: Q.rotate(q, [4, 0, 0]) }, { frictionStatic: 0.4, frictionDynamic: 0.4 });
      const w = run(new CpuWorld(s), 200);
      return Math.hypot(w.bodies.x[3], w.bodies.x[5]);
    };
    const reference = slide(0);
    for (const a of [0.3, 0.8, 2]) expect(slide(a)).toBeCloseTo(reference, 3);
  });
  it('makes a sliding ball roll at 5/7 of its speed, and does not stop it afterwards', () => {
    const s = emptyScene();
    addGround(s);
    addSphere(s, [0, 0.498, 0], 0.5, 3, { linVel: [7, 0, 0] });
    const w = run(new CpuWorld(s, { angularDamping: 0 }), 120);
    expect(w.bodies.v[3]).toBeCloseTo(5, 1);
    expect(w.bodies.w[5]).toBeCloseTo(-10, 0);
    const before = w.bodies.v[3];
    run(w, 300);
    expect(w.bodies.v[3] / before).toBeGreaterThan(0.99);
  });
});

describe('energy', () => {
  it('never grows by more than a trace in a tumbling pile', () => {
    const s = emptyScene();
    addGround(s);
    const rng = createRng(9);
    for (let i = 0; i < 24; i++) {
      const rot = Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
      const pos: Vec3 = [0.9 * (i % 2) + 0.1 * rng.gauss(), 1 + 0.9 * Math.floor(i / 4), 0.9 * (Math.floor(i / 2) % 2)];
      addBox(s, pos, [0.4, 0.25, 0.3], [20, 100, 300][i % 3], { rot });
    }
    const w = new CpuWorld(s);
    const start = energy(w);
    let last = start;
    let worst = 0;
    run(w, 600, () => {
      const now = energy(w);
      worst = Math.max(worst, now - last);
      last = now;
    });
    expect(worst / start).toBeLessThan(2e-3);
    expect(last).toBeLessThan(start);
    expect(speed(w)).toBeLessThan(0.05);
  });
  it('separates overlapping bodies gently', () => {
    const s = emptyScene();
    addGround(s);
    addBox(s, [0, 0.3, 0], [0.5, 0.5, 0.5], 5);
    let fastest = 0;
    const w = new CpuWorld(s);
    run(w, 300, () => (fastest = Math.max(fastest, speed(w))));
    expect(fastest).toBeLessThan(0.3);
    expect(w.maxPenetration()).toBeLessThan(0.02);
  });
  it('repairs what an impact has left within a second', () => {
    const s = emptyScene();
    addGround(s);
    addBox(s, [0, 0.46, 0], [0.5, 0.5, 0.5], 5);
    // At contactAlpha alone it would still be 22 mm.
    expect(run(new CpuWorld(s), 60).maxPenetration()).toBeLessThan(0.013);
  });
});

describe('single precision', () => {
  it('follows the double-precision solution', () => {
    const scene = pendulum({ links: 20, ratio: 50_000, angle: 1 });
    const [a, b] = (['f64', 'f32'] as const).map((precision) => new CpuWorld(scene, { iterations: 30 }, { precision }));
    let worst = 0;
    for (let i = 0; i < 120; i++) {
      a.step();
      b.step();
      a.bodies.x.forEach((x, k) => (worst = Math.max(worst, Math.abs(x - b.bodies.x[k]))));
    }
    expect(worst).toBeLessThan(0.08);
  });
});

describe('solver variants', () => {
  it('visiting bodies by colour gives a valid colouring and the same rest state', () => {
    const w = run(new CpuWorld(stack(6), {}, { order: 'color' }), 300);
    expect(w.colorCount).toBe(2);
    const v = run(new CpuWorld(stack(6)), 300);
    for (let i = 1; i <= 6; i++) expect(w.bodies.x[3 * i + 1]).toBeCloseTo(v.bodies.x[3 * i + 1], 3);
  });
  it('is deterministic', () => {
    const [a, b] = [0, 1].map(() => run(new CpuWorld(shaken(stack(5))), 100));
    expect([...a.bodies.x]).toEqual([...b.bodies.x]);
  });
  it('post-stabilisation removes the error at once instead of 1% per step', () => {
    const s = emptyScene();
    addGround(s);
    addBox(s, [0, 0.4, 0], [0.5, 0.5, 0.5], 5);
    const w = new CpuWorld(s, { postStabilize: true });
    let fastest = 0;
    run(w, 5, () => (fastest = Math.max(fastest, speed(w))));
    expect(w.bodies.x[4]).toBeGreaterThan(0.49);
    expect(fastest).toBeLessThan(0.05);
    const calm = run(new CpuWorld(shaken(stack(10)), { postStabilize: true }), 600);
    expect(speed(calm)).toBeLessThan(0.01);
    expect(calm.maxPenetration()).toBeLessThan(0.004);
  });
  it('stiffness rescaling (Eq. 14) stops sliding blocks too', () => {
    const { scene, friction } = slidingBlocks(5, 4);
    const w = run(new CpuWorld(scene, { stiffnessRescaling: true, iterations: 10 }), 400);
    friction.forEach((mu, i) => {
      const exact = 25 / (2 * mu * 9.81);
      expect(Math.abs(w.bodies.x[3 * (i + 1)] - exact) / exact).toBeLessThan(0.05);
    });
  });
  it('substeps make a stiff chain stiffer', () => {
    const sag = (substeps: number, iterations: number): number => {
      const w = new CpuWorld(pendulum({ links: 20 }), { substeps, iterations });
      let worst = 0;
      run(w, 120, () => (worst = Math.max(worst, -4.5 - w.bodies.x[3 * 21 + 1])));
      return worst;
    };
    const whole = sag(1, 20);
    expect(whole).toBeLessThan(0.01);
    expect(sag(5, 4)).toBeLessThan(0.5 * whole);
  });
});

describe('compound bodies', () => {
  it('stands on four feet', () => {
    const s = emptyScene();
    addGround(s);
    const table = addBody(s, { pos: [0, 0.75, 0], mass: 12, inertia: [1, 1.6, 1] });
    addCollider(s, table, { type: 'box', half: [0.6, 0.05, 0.4] }, { pos: [0, 0.2, 0] });
    for (const x of [-0.5, 0.5]) for (const z of [-0.3, 0.3]) addCollider(s, table, { type: 'capsule', radius: 0.05, halfLength: 0.4 }, { pos: [x, -0.3, z] });
    const w = run(new CpuWorld(s), 300);
    expect(w.contacts.count).toBe(4);
    expect(w.bodies.x[4]).toBeCloseTo(0.748, 3);
    expect(speed(w)).toBeLessThan(1e-4);
    let load = 0;
    w.visitRows((r) => (load += r.row === 0 ? r.lambda : 0));
    expect(load).toBeCloseTo(12 * 9.81, 1);
  });
});
