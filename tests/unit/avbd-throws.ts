// Fast bodies against thin plates, for both solvers.
import * as Q from '../../src/math/quat.ts';
import { createRng } from '../../src/math/rng.ts';
import type { Quat, SceneDesc, Vec3 } from '../../src/scene/types.ts';
import { addBody, addBox, addCollider, addSphere, emptyScene } from './avbd-scenes.ts';

/**
 * Adds to `s` a ball, cube, chip, rod or capsule of 5 to 20 cm, spinning, that flies at a plate of 2 x 2 m. The plate is 2 to 10 cm thick and, unless its mass
 * is 0, free to move.
 */
export function addThrow(s: SceneDesc, seed: number, speed: number, plateMass: number, at: Vec3 = [0, 0, 0]): { plate: number; shot: number } {
  const rng = createRng(seed);
  const half: Vec3 = [1, 1, rng.pick([0.01, 0.02, 0.05])];
  const rot = Q.normalize([0.3 * rng.gauss(), 0.3 * rng.gauss(), 0.3 * rng.gauss(), 1]);
  const plate = addBox(s, at, half, plateMass || 1, { rot, motion: plateMass > 0 ? 'dynamic' : 'static' });
  const way = Q.rotate(Q.fromEuler(rng.range(-0.9, 0.9), rng.range(-0.9, 0.9), 0), [0, 0, -1]);
  const back = rng.range(0.5, 3);
  const size = rng.range(0.05, 0.2);
  const pos: Vec3 = [at[0] + rng.range(-0.6, 0.6) - way[0] * back, at[1] + rng.range(-0.6, 0.6) - way[1] * back, at[2] - way[2] * back];
  const thrown = {
    rot: Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]) as Quat, linVel: way.map((v) => v * speed) as Vec3,
    angVel: [8 * rng.gauss(), 8 * rng.gauss(), 8 * rng.gauss()] as Vec3,
  };
  const volume = 8 * size ** 3;
  switch (seed % 5) {
    case 0: return { plate, shot: addSphere(s, pos, size, 500 * volume, thrown) };
    case 1: return { plate, shot: addBox(s, pos, [size, size, size], 1000 * volume, thrown) };
    case 2: return { plate, shot: addBox(s, pos, [size, size, 0.1 * size], 100 * volume, thrown) };
    case 3: return { plate, shot: addBox(s, pos, [0.15 * size, 0.15 * size, 1.5 * size], 34 * volume, thrown) };
    default: {
      const mass = 150 * volume;
      const across = (mass * size * size) / 2;
      const shot = addBody(s, { pos, mass, inertia: [across, 0.08 * mass * size * size, across], ...thrown });
      addCollider(s, shot, { type: 'capsule', radius: 0.4 * size, halfLength: size });
      return { plate, shot };
    }
  }
}

/** Many throws side by side in one world. */
export function throws(count: number, speed: number, plateMass: number): { scene: SceneDesc; pairs: { plate: number; shot: number }[] } {
  const scene = emptyScene();
  const row = Math.ceil(Math.sqrt(count));
  const pairs = Array.from({ length: count }, (_, i) => addThrow(scene, i + 1, speed, plateMass, [100 * (i % row - row / 2), 100 * (Math.floor(i / row) - row / 2), 0]));
  return { scene, pairs };
}

/** Says whether a body has crossed the middle plane of its plate inside the outline, from one look to the next. */
export class Crossing {
  passed = false;
  private last: Vec3 | null = null;

  look(shot: Vec3, plate: Vec3, rot: Quat): void {
    const now = Q.rotateInv(rot, [shot[0] - plate[0], shot[1] - plate[1], shot[2] - plate[2]]);
    const { last } = this;
    this.last = now;
    if (!last || last[2] * now[2] >= 0) return;
    const f = last[2] / (last[2] - now[2]);
    if (Math.abs(last[0] + f * (now[0] - last[0])) < 0.95 && Math.abs(last[1] + f * (now[1] - last[1])) < 0.95) this.passed = true;
  }
}
