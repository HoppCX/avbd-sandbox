// Bodies that hit something fast: they must neither come out with more energy than they went in with nor on the other side of a thin plate.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import * as Q from '../../src/math/quat.ts';
import type { Quat } from '../../src/scene/types.ts';
import { addBody, addBox, addCollider, addGround, addSphere, emptyScene } from './avbd-scenes.ts';
import { addThrow, Crossing } from './avbd-throws.ts';

describe('thrown at a plate', () => {
  for (const [speed, plateMass, most] of [[20, 0, 1], [60, 0, 4], [20, 300, 1], [60, 100, 5]] as const) {
    it(`${speed} m/s at ${plateMass > 0 ? `${plateMass} kg` : 'a fixed plate'}`, () => {
      let through = 0;
      for (let seed = 1; seed <= 100; seed++) {
        const s = emptyScene();
        const { plate, shot } = addThrow(s, seed, speed, plateMass);
        const w = new CpuWorld(s, { gravity: [0, 0, 0], angularDamping: 0 });
        const crossing = new Crossing();
        const start = w.kineticEnergy();
        for (let i = 0; i < 30; i++) {
          crossing.look(w.bodies.position(shot), w.bodies.position(plate), w.bodies.q.subarray(4 * plate, 4 * plate + 4) as unknown as Quat);
          w.step();
          expect(w.kineticEnergy() / start, `seed ${seed}`).toBeLessThan(1.05);
        }
        if (crossing.passed) through++;
      }
      expect(through).toBeLessThanOrEqual(most);
    });
  }
});

describe('a body on its own', () => {
  it('keeps a spin of more than half a turn per step', () => {
    const s = emptyScene();
    const ball = addSphere(s, [0, 0, 0], 0.05, 1, { angVel: [0, 250, 0] });
    const w = new CpuWorld(s, { gravity: [0, 0, 0], angularDamping: 0 });
    for (let i = 0; i < 30; i++) w.step();
    expect(w.bodies.w[3 * ball + 1]).toBeCloseTo(250, 6);
  });

  it('does not come to rest with an edge in the ground', () => {
    // Thin and wide, so that all eight corners are within reach of the ground when it lands.
    const s = emptyScene();
    addGround(s);
    addBox(s, [-0.1, 2.1, 1.3], [0.044, 0.54, 0.43], 1.7, { rot: Q.normalize([-0.8255, 0.1328, 0.1887, -0.5152]) });
    const w = new CpuWorld(s, { iterations: 20 });
    for (let i = 0; i < 300; i++) w.step();
    expect(w.maxPenetration()).toBeLessThan(0.004);
    expect(Math.hypot(...w.bodies.w.slice(3, 6))).toBeLessThan(1e-3);
  });

  it('is not driven by its own friction when clamped rows are rescaled (Eq. 14)', () => {
    const s = emptyScene();
    addGround(s);
    addBody(s, { pos: [0, 0.11, 0], rot: Q.normalize([-0.4379, 0.636, -0.5379, -0.3382]), mass: 0.045, inertia: [2e-5, 1e-6, 2e-5] });
    addCollider(s, 1, { type: 'capsule', radius: 0.0069, halfLength: 0.0333 });
    const w = new CpuWorld(s, { stiffnessRescaling: true, kStart: 1000 });
    const start = w.gravityEnergy();
    for (let i = 0; i < 120; i++) {
      w.step();
      expect(w.kineticEnergy() + w.gravityEnergy()).toBeLessThan(1.01 * start);
    }
  });
});

it('a light hinged box between its anchor and 265 kg at 10 m/s', () => {
  const s = emptyScene();
  const post = addBody(s, { pos: [0, 0, 0], motion: 'static' });
  const box = addBox(s, [0, 0.47, 0], [0.021, 0.047, 0.021], 0.17);
  s.joints.push({
    bodyA: post, bodyB: box, anchorA: [0, 0.523, 0], anchorB: [0, 0.053, 0], frameA: [0, 0, 0, 1], frameB: [0, 0, 0, 1], linear: [true, true, true], angular: { type: 'hinge' },
    linearStiffness: Infinity, angularStiffness: Infinity, breakForce: Infinity, breakTorque: Infinity, collide: false,
  });
  const ball = addSphere(s, [0.575, 0.392, -0.122], 0.274, 265, { linVel: [-10.2, 0, 2.17] });
  addGround(s);
  const w = new CpuWorld(s);
  const energy = (): number => w.kineticEnergy() + w.gravityEnergy();
  const start = energy();
  for (let i = 0; i < 120; i++) {
    w.step();
    expect(energy()).toBeLessThan(1.001 * start);
  }
  expect(Math.hypot(...w.bodies.v.slice(3 * box, 3 * box + 3))).toBeLessThan(12);
  expect(w.bodies.x[3 * ball + 1]).toBeGreaterThan(0.26);
});
