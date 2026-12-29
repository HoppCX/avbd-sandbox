// The claims of the paper's figures, as assertions on the reference solver with the default parameters. Every scene uses the
// same alpha, beta, gamma and kStart; only the iteration and substep counts of the figure change.
import { describe, expect, it } from 'vitest';
import { CpuWorld, type CpuWorldOptions } from '../../src/cpu/world.ts';
import type { SceneDesc, SolverParams } from '../../src/scene/types.ts';
import { cardTower, invertedPyramid, pendulum, slidingBlocks, springBridge, twoSprings } from './avbd-scenes.ts';

const COLOR: CpuWorldOptions = { order: 'color' };
const speed = (w: CpuWorld): number => Math.max(...Array.from(w.bodies.v, Math.abs));

/** Records `sample` after every step. */
function trace(scene: SceneDesc, params: Partial<SolverParams>, steps: number, sample: (w: CpuWorld) => number): number[] {
  const w = new CpuWorld(scene, params, COLOR);
  return Array.from({ length: steps }, () => {
    w.step();
    return sample(w);
  });
}
/** Largest distance between two curves, relative to the range of the first. */
function mismatch(reference: number[], curve: number[]): number {
  const range = Math.max(...reference) - Math.min(...reference);
  return Math.max(...reference.map((r, i) => Math.abs(r - curve[i]))) / range;
}

describe('Fig. 2: stiff and soft springs, ratio 10,000', () => {
  const lowest = (w: CpuWorld): number => w.bodies.x[7];
  const scene = twoSprings(1000, 10_000, false);
  const reference = trace(scene, { method: 'vbd', iterations: 5000 }, 60, lowest);
  it('5 iterations of AVBD follow the converged motion', () => {
    expect(mismatch(reference, trace(scene, { iterations: 5 }, 60, lowest))).toBeLessThan(0.04);
  });
  it('5 iterations of VBD do not, and 100 are still worse than 5 of AVBD', () => {
    expect(mismatch(reference, trace(scene, { method: 'vbd', iterations: 5 }, 60, lowest))).toBeGreaterThan(0.5);
    expect(mismatch(reference, trace(scene, { method: 'vbd', iterations: 100 }, 60, lowest))).toBeGreaterThan(0.15);
  });
});

describe('Fig. 4: a bridge of alternating springs, ratio 10,000', () => {
  const sag = (w: CpuWorld): number => w.bodies.x[3 * 5 + 1];
  const scene = springBridge(10, 200, 10_000);
  const reference = trace(scene, { method: 'vbd', iterations: 5000 }, 90, sag);
  it('AVBD is right with 5 iterations where VBD hangs behind', () => {
    expect(mismatch(reference, trace(scene, { iterations: 5 }, 90, sag))).toBeLessThan(0.05);
    expect(mismatch(reference, trace(scene, { method: 'vbd', iterations: 5 }, 90, sag))).toBeGreaterThan(0.35);
  });
  it('the stiff springs open by millimetres, not decimetres', () => {
    const w = new CpuWorld(scene, { iterations: 5 }, COLOR);
    for (let i = 0; i < 300; i++) w.step();
    w.visitRows((r) => {
      if (r.index % 2 === 1) expect(Math.abs(r.error)).toBeLessThan(0.01);
    });
  });
});

describe('Fig. 6: card tower, 5 substeps of 5 iterations', () => {
  it('stands on friction alone and comes to rest', () => {
    const scene = cardTower(5, 0.6);
    const w = new CpuWorld(scene, { substeps: 5, iterations: 5 }, COLOR);
    for (let i = 0; i < 600; i++) w.step();
    scene.bodies.forEach((b, i) => b.pos.forEach((x, k) => expect(Math.abs(w.bodies.x[3 * i + k] - x)).toBeLessThan(0.02)));
    expect(speed(w)).toBeLessThan(1e-3);
  });
  it('collapses without exploding when the cards are too slippery', () => {
    for (const mu of [0.05, 0.15, 0.25]) {
      const scene = cardTower(4, mu);
      const w = new CpuWorld(scene, { substeps: 5, iterations: 5 }, COLOR);
      let fastest = 0;
      for (let i = 0; i < 300; i++) {
        w.step();
        fastest = Math.max(fastest, speed(w));
      }
      const top = scene.bodies.length - 1;
      expect(w.bodies.x[3 * top + 1]).toBeLessThan(0.5 * scene.bodies[top].pos[1]);
      // A 2 m fall reaches 6.3 m/s. Nothing may be shot out faster than that.
      expect(fastest).toBeLessThan(6.3);
    }
  });
});

describe('Fig. 7: chain of 50 links with a ball of 50,000 times their mass', () => {
  const swing = (params: Partial<SolverParams>, options = COLOR): { stretch: number; gain: number } => {
    const w = new CpuWorld(pendulum({ angle: Math.PI / 2 }), params, options);
    const start = w.gravityEnergy();
    let stretch = 0;
    let gain = 0;
    for (let i = 0; i < 480; i++) {
      w.step();
      const o = 3 * 51;
      stretch = Math.max(stretch, Math.hypot(w.bodies.x[o], w.bodies.x[o + 1], w.bodies.x[o + 2]) / 10.5 - 1);
      gain = Math.max(gain, (w.gravityEnergy() + w.kineticEnergy() - start) / (50_000 * 9.81 * 10.5));
    }
    return { stretch, gain };
  };
  it('stretches by under 2% with 20 iterations and gains no energy', () => {
    const { stretch, gain } = swing({ iterations: 20 });
    expect(stretch).toBeLessThan(0.02);
    expect(gain).toBeLessThan(0.01);
  });
  it('stretches further with 5 iterations but still gains no energy', () => {
    const { stretch, gain } = swing({ iterations: 5 });
    expect(stretch).toBeLessThan(0.05);
    expect(gain).toBeLessThan(0.001);
  });
  it('works the same in single precision', () => {
    const { stretch, gain } = swing({ iterations: 20 }, { ...COLOR, precision: 'f32' });
    expect(stretch).toBeLessThan(0.02);
    expect(gain).toBeLessThan(0.01);
  });
  it('is torn far apart by VBD with 20 iterations', () => {
    expect(swing({ iterations: 20, method: 'vbd' }).stretch).toBeGreaterThan(1);
  });
});

describe('Fig. 10: every box weighs eight times the one below', () => {
  for (const precision of ['f64', 'f32'] as const) {
    it(`stands with 20 iterations and hardly any penetration, ${precision}`, () => {
      const w = new CpuWorld(invertedPyramid(6, 0.25), { iterations: 20 }, { ...COLOR, precision });
      let deepest = 0;
      for (let i = 0; i < 600; i++) {
        w.step();
        deepest = Math.max(deepest, w.maxPenetration());
      }
      // The lowest box is 0.5 m wide and carries 37,000 times its own weight.
      expect(deepest).toBeLessThan(0.03);
      expect(w.maxPenetration()).toBeLessThan(0.005);
      expect(Math.hypot(w.bodies.x[18], w.bodies.x[20])).toBeLessThan(1e-3);
      expect(speed(w)).toBeLessThan(1e-3);
    });
  }
  it('is crushed under VBD', () => {
    const w = new CpuWorld(invertedPyramid(6, 0.25), { iterations: 20, method: 'vbd' }, COLOR);
    for (let i = 0; i < 300; i++) w.step();
    expect(w.maxPenetration()).toBeGreaterThan(0.1);
  });
});

describe('Fig. 11: sliding to rest', () => {
  it('stops within a few percent of v^2 / (2 mu g) for friction 0.1 to 0.8', () => {
    const { scene, friction } = slidingBlocks(5);
    const w = new CpuWorld(scene, { iterations: 4 }, COLOR);
    for (let i = 0; i < 400; i++) w.step();
    expect(speed(w)).toBeLessThan(1e-4);
    friction.forEach((mu, i) => {
      const distance = w.bodies.x[3 * (i + 1)];
      const exact = 25 / (2 * mu * 9.81);
      expect(Math.abs(distance - exact) / exact, `mu ${mu}`).toBeLessThan(0.03);
      // Against the exact solution of the time-stepped problem, what is left is solver error only.
      let v = 5;
      let x = 0;
      const dv = (mu * 9.81) / 60;
      while (v > dv) x += (v -= dv) / 60;
      expect(Math.abs(distance - x) / x, `mu ${mu}, discrete`).toBeLessThan(0.002);
    });
  });
});

describe('Fig. 15: parameters, on the hanging chain', () => {
  // Sag of the ball below its ideal height over 6 seconds.
  const sag = (params: Partial<SolverParams>): { max: number; end: number } => {
    const s = trace(pendulum(), { iterations: 20, ...params }, 360, (w) => -10.5 - w.bodies.x[3 * 51 + 1]);
    return { max: Math.max(...s.map(Math.abs)), end: s[s.length - 1] };
  };
  it('beta: anything from 1 to 1000 works', () => {
    for (const beta of [1, 10, 100, 1000]) expect(sag({ beta }).max).toBeLessThan(0.03);
  });
  it('alpha: 0 is explosive, 1 never recovers, the rest is fine', () => {
    expect(sag({ alpha: 0 }).max).toBeGreaterThan(2);
    for (const alpha of [0.75, 0.95, 0.99]) expect(sag({ alpha }).max).toBeLessThan(0.03);
    // The error made at the start is small, but at 1 all of it stays, while 0.95 makes good half of it.
    const kept = sag({ alpha: 1 }), repaired = sag({ alpha: 0.95 });
    expect(kept.end).toBeGreaterThan(0.99 * kept.max);
    expect(repaired.end).toBeLessThan(0.6 * repaired.max);
    expect(kept.end).toBeGreaterThan(3 * repaired.end);
  });
  it('gamma: the chain stretches without warm starting', () => {
    const [none, some, most] = [0, 0.75, 0.99].map((gamma) => sag({ gamma }).end);
    expect(none).toBeGreaterThan(2 * some);
    expect(some).toBeGreaterThan(most);
  });
  it('iterations: more is stiffer', () => {
    const s = [2, 5, 20, 60].map((iterations) => sag({ iterations }).max);
    for (let i = 1; i < s.length; i++) expect(s[i]).toBeLessThan(0.3 * s[i - 1]);
    expect(s[3]).toBeLessThan(0.01);
  });
});
