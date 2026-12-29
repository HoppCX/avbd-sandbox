// Cylinders and hulls that hit something fast, and in piles: like everything else they must neither gain energy nor come out behind a thin plate.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import * as Q from '../../src/math/quat.ts';
import { createRng, type Rng } from '../../src/math/rng.ts';
import * as v3 from '../../src/math/vec.ts';
import { SceneBuilder, type ShapeOptions } from '../../src/scene/builder.ts';
import type { Quat, SceneDesc, Vec3 } from '../../src/scene/types.ts';
import { Crossing } from './avbd-throws.ts';

const turn = (rng: Rng): Quat => Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
const stone = (rng: Rng, size: number): Vec3[] =>
  Array.from({ length: 6 + rng.int(14) }, () => v3.scale(v3.normalize([rng.gauss(), rng.gauss(), rng.gauss()]), size * rng.range(0.7, 1)));

/** Crossing looks along Z, the plates here lie flat. */
const UPRIGHT = Q.fromAxisAngle([1, 0, 0], -Math.PI / 2);

/** A barrel, a disc or a stone. */
function piece(b: SceneBuilder, rng: Rng, kind: number, size: number, options: ShapeOptions): number {
  if (kind === 0) return b.cylinder(size * rng.range(0.2, 0.45), size * rng.range(0.2, 0.45), options);
  if (kind === 1) return b.cylinder(size * rng.range(0.3, 0.45), size * rng.range(0.03, 0.08), options);
  return b.hull(stone(rng, 0.45 * size), options);
}

describe('thrown at a thin plate', () => {
  it.each([[20, 'box', 1], [60, 'box', 2], [60, 'hull', 2], [60, 'cylinder', 2]] as const)('%d m/s, a %s', (speed, under, most) => {
    let through = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const b = new SceneBuilder(), rng = createRng(seed), wall = { at: [0, 0, 0] as Vec3, motion: 'static' as const };
      const plate = under === 'box' ? b.box([1.5, 0.01, 1.5], wall) : under === 'cylinder' ? b.cylinder(1.5, 0.01, wall)
        : b.hull([-1.5, 1.5].flatMap((x) => [-0.01, 0.01].flatMap((y) => [-1.5, 1.5].map((z): Vec3 => [x, y, z]))), wall);
      const way = v3.normalize([rng.range(-1.2, 1.2), -1, rng.range(-1.2, 1.2)]);
      const shot = piece(b, rng, seed % 3, rng.range(0.12, 0.35), {
        at: v3.addScaled([rng.range(-0.4, 0.4), 0, rng.range(-0.4, 0.4)], way, -1 - rng.next() * speed / 60), rot: turn(rng), density: 1000,
        vel: v3.scale(way, speed), spin: v3.scale([rng.gauss(), rng.gauss(), rng.gauss()], 15),
      });
      const w = new CpuWorld(b.build(), { gravity: [0, 0, 0], angularDamping: 0 }), crossing = new Crossing(), start = w.kineticEnergy();
      for (let i = 0; i < 30; i++) {
        crossing.look(w.bodies.position(shot), w.bodies.position(plate), UPRIGHT);
        w.step();
        expect(w.kineticEnergy() / start, `seed ${seed}`).toBeLessThan(1.05);
      }
      if (crossing.passed) through++;
    }
    expect(through).toBeLessThanOrEqual(most);
  }, 60_000);
});

describe('piles', () => {
  const pile = (seed: number, size: number): SceneDesc => {
    const b = new SceneBuilder(), rng = createRng(seed);
    b.ground({ friction: 0.5 });
    for (let i = 0; i < 12; i++) {
      piece(b, rng, i % 3, size, {
        at: [((i % 2) - 0.5) * 1.1 * size + 0.1 * size * rng.range(-1, 1), (1.1 + Math.floor(i / 4) * 1.3) * size, ((Math.floor(i / 2) % 2) - 0.5) * 1.1 * size + 0.1 * size * rng.range(-1, 1)],
        rot: turn(rng), density: 1000 * 100 ** rng.range(-0.5, 0.5),
      });
    }
    return b.build();
  };
  it.each([[1, 1.5], [0.03, 0.6]])('of pieces of %d m gain no energy', (size, seconds) => {
    for (let seed = 1; seed <= 6; seed++) {
      const w = new CpuWorld(pile(seed, size), {}, { order: 'color' }), energy = (): number => w.kineticEnergy() + w.gravityEnergy(), start = energy();
      let last = start, gain = 0;
      for (let t = 0; t < seconds; t += w.params.dt) { w.step(); const now = energy(); gain += Math.max(0, now - last); last = now; }
      expect(gain / start, `seed ${seed}`).toBeLessThan(0.02);
    }
  }, 60_000);
});
