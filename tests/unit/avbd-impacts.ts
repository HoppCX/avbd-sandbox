// Collapsing piles with nothing tuned to suit them. Whatever happens in them, contacts and joints must not create energy.
import * as Q from '../../src/math/quat.ts';
import { createRng } from '../../src/math/rng.ts';
import * as V from '../../src/math/vec.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { SceneDesc, Vec3 } from '../../src/scene/types.ts';

/** Hubs with four limbs on cone joints, dropped in layers. */
export function jackPile(count: number, seed: number, swing: number, twist: number): SceneDesc {
  const b = new SceneBuilder();
  const rng = createRng(seed);
  b.ground({ friction: 0.7 });
  for (let n = 0; n < count; n++) {
    const at: Vec3 = [((n % 2) - 0.5) * 0.5, 0.4 + Math.floor(n / 4) * 0.45, ((Math.floor(n / 2) % 2) - 0.5) * 0.5];
    const rot = Q.fromEuler(rng.range(0, 2 * Math.PI), rng.range(-0.2, 0.2), rng.range(-0.2, 0.2));
    const hub = b.box([0.07, 0.07, 0.07], { at, rot, density: 250 });
    for (const axis of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] as const) {
      const out = Q.rotate(rot, [...axis]);
      const limb = b.capsule(0.035, 0.065, { at: V.addScaled(at, out, 0.177), rot: Q.fromTo([0, 1, 0], out), density: 250 });
      b.cone(hub, limb, V.addScaled(at, out, 0.074), out, { swing, twist: [-twist, twist] });
    }
  }
  return b.build();
}

/** Boxes, balls and capsules of `size` metres and random proportions, with densities spread over a factor of `ratio`. */
export function mixedDrop(count: number, seed: number, size = 1, ratio = 100): SceneDesc {
  const b = new SceneBuilder();
  const rng = createRng(seed);
  b.ground({ friction: 0.5 });
  for (let i = 0; i < count; i++) {
    const at: Vec3 = [
      ((i % 2) - 0.5) * 1.1 * size + 0.1 * size * rng.range(-1, 1),
      (1.1 + Math.floor(i / 4) * 1.3) * size,
      ((Math.floor(i / 2) % 2) - 0.5) * 1.1 * size + 0.1 * size * rng.range(-1, 1),
    ];
    const rot = Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
    const o = { at, rot, density: 1000 * ratio ** rng.range(-0.5, 0.5) };
    const side = (): number => rng.range(0.15, 0.45) * size;
    if (i % 3 === 0) b.box([side(), side(), side()], o);
    else if (i % 3 === 1) b.sphere(rng.range(0.2, 0.45) * size, o);
    else b.capsule(rng.range(0.1, 0.25) * size, rng.range(0.1, 0.35) * size, o);
  }
  return b.build();
}

/** Speed a body reaches when it falls freely from the top of the scene. Nothing in a passive pile should beat it by much. */
export function fallSpeed(scene: SceneDesc): number {
  return Math.sqrt(2 * 9.81 * Math.max(...scene.bodies.map((b) => b.pos[1])));
}
