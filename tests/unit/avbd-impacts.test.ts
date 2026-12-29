// One-sided constraints under impact. An open contact, slack rope or idle limit must neither hold a body back nor let it cycle through the
// constraint, and nothing here may gain energy. GPU counterpart: tests/gpu/solverImpacts.test.ts.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { createRng } from '../../src/math/rng.ts';
import type { SceneDesc, SolverParams } from '../../src/scene/types.ts';
import { jackPile, mixedDrop } from './avbd-impacts.ts';
import { addBody, addBox, addCollider, addGround, addSphere, addSpring, emptyScene } from './avbd-scenes.ts';

/** Sum of all increases of the total energy in units of the energy at the start, which potentials measure from the ground. */
function energyGain(scene: SceneDesc, params: Partial<SolverParams>, seconds: number): number {
  const w = new CpuWorld(scene, params, { order: 'color' });
  const energy = (): number => w.kineticEnergy() + w.gravityEnergy();
  const start = energy();
  let last = start, gain = 0;
  for (let t = 0; t < seconds; t += w.params.dt) {
    w.step();
    const now = energy();
    gain += Math.max(0, now - last);
    last = now;
  }
  return gain / start;
}

const budgets: Partial<SolverParams>[] = [{}, { iterations: 30 }, { substeps: 8, iterations: 3 }];

describe('piles gain no energy', () => {
  for (const params of budgets) {
    const name = `${params.substeps ?? 1} x ${params.iterations ?? 10}`;
    it(`cone joints, tight and wide, ${name}`, () => {
      for (const [swing, twist] of [[0.02, 0.02], [0.5, 0.3]] as const) {
        for (let seed = 1; seed <= 8; seed++) expect(energyGain(jackPile(8, seed, swing, twist), params, 1.2), `swing ${swing}, seed ${seed}`).toBeLessThan(0.05);
      }
    }, 180_000);

    it(`boxes, balls and capsules with densities 1 : 100, ${name}`, () => {
      for (let seed = 1; seed <= 4; seed++) expect(energyGain(mixedDrop(12, seed), params, 1.5), `seed ${seed}`).toBeLessThan(0.02);
    }, 180_000);
  }

  // Friction that outlived the pressure of a contact used to shoot light bodies out of a pile, at millions of m/s in the end.
  it('with rescaled stiffness (Eq. 14)', () => {
    const params = { stiffnessRescaling: true };
    for (let seed = 1; seed <= 4; seed++) expect(energyGain(mixedDrop(12, seed), params, 1.5), `seed ${seed}`).toBeLessThan(0.02);
    for (let seed = 1; seed <= 4; seed++) expect(energyGain(jackPile(8, seed, 0.5, 0.3), params, 1.2), `jacks, seed ${seed}`).toBeLessThan(0.05);
  }, 180_000);

  it('at 2 cm and at 20 m, and with densities 1 : 10,000', () => {
    for (let seed = 1; seed <= 3; seed++) {
      expect(energyGain(mixedDrop(12, seed, 0.02), {}, 0.5)).toBeLessThan(0.02);
      expect(energyGain(mixedDrop(12, seed, 20), {}, 6)).toBeLessThan(0.03);
      expect(energyGain(mixedDrop(12, seed, 1, 1e4), {}, 1.5)).toBeLessThan(0.02);
    }
  }, 180_000);

  // Not solved: at worst (seed 28) this ends with twice the energy it began with, although most throws lose energy. The bound only guards
  // against the endless cycle of an open rope that Algorithm 1 forgets, which multiplied the energy by thousands.
  it('a double pendulum on ropes, thrown to the end of its tether, known limit', () => {
    let gained = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const s = emptyScene();
      const rng = createRng(seed);
      let last = addBody(s, { pos: [0, 3, 0], motion: 'static' });
      for (let k = 0; k < 2; k++) {
        const ball = addSphere(s, [0, 2.5 - 0.5 * k, 0], 0.1, Math.exp(rng.range(-2.3, 2.3)), { linVel: [rng.gauss() * 6, rng.gauss() * 6, rng.gauss() * 6] });
        addSpring(s, last, ball, 0.6, { mode: 'rope', stiffness: Infinity });
        last = ball;
      }
      const gain = energyGain(s, { substeps: 8, iterations: 3 }, 3);
      expect(gain, `seed ${seed}`).toBeLessThan(2.5);
      if (gain > 0.1) gained++;
    }
    expect(gained).toBeLessThan(20);
  });
});

describe('open contacts', () => {
  it('do not slow a body that leaves the ground', () => {
    const s = emptyScene();
    addGround(s);
    const box = addBox(s, [0, 0.5, 0], [0.5, 0.5, 0.5], 100);
    const w = new CpuWorld(s, { iterations: 4, angularDamping: 0 });
    for (let i = 0; i < 60; i++) w.step();
    w.setBodyVelocity(box, [1, 0.5, 0]);
    w.step();
    expect(w.bodies.v[3 * box + 1]).toBeCloseTo(0.5 - 9.81 / 60, 9);
  });

  it('do not pull: a support 1 mm too low carries nothing', () => {
    const s = emptyScene();
    // Contacts rest at the slop, 2 mm deep, so the middle support is 3 mm down.
    for (const [x, top] of [[-0.8, 0], [0.8, 0], [0, -0.003]] as const) {
      addCollider(s, addBody(s, { pos: [x, top - 0.1, 0], motion: 'static' }), { type: 'box', half: [0.1, 0.1, 0.5] });
    }
    addBox(s, [0, 0.1, 0], [1, 0.1, 0.4], 100);
    const w = new CpuWorld(s);
    for (let i = 0; i < 180; i++) w.step();
    const load = [0, 0, 0];
    w.visitRows((r) => { if (r.kind === 'contact' && r.row % 3 === 0) load[Math.min(r.bodyA, r.bodyB)]! += r.lambda; });
    expect(load[2]).toBe(0);
    for (const side of [0, 1]) expect(load[side]).toBeCloseTo((100 * 9.81) / 2, 0);
  });
});
