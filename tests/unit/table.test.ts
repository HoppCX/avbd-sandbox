// The trick with the tablecloth. Nothing in the scene knows how it is meant to end: whether the dishes stay is up to friction, inertia and the speed.
import { describe, expect, it } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { table } from '../../src/scene/scenes/table.ts';
import { TABLE } from '../../src/scene/scenes/table-ware.ts';

const SETTLE = 15;

function pull(speed: number, ticks: number): { standing: number[]; fallen: number[]; dishes: number; farthest: number; stirred: number; clothOnTable: number; energy: number } {
  const scene = table.build({ speed, guests: 4 }), world = new CpuWorld(scene), { x } = world.bodies;
  const solid = scene.bodies.flatMap((b, i) => (b.motion === 'dynamic' && b.inertia[0] > 0 ? [i] : []));
  // Everything that stands on the cloth: neither the rod in its hem nor the chandelier.
  const dishes = solid.filter((i) => scene.bodies[i]!.pos[1] > TABLE && scene.bodies[i]!.mass < 4);
  const moved = (from: Float64Array, i: number): number => Math.hypot(x[3 * i]! - from[3 * i]!, x[3 * i + 1]! - from[3 * i + 1]!, x[3 * i + 2]! - from[3 * i + 2]!);
  const step = (action: boolean): void => {
    scene.update!({
      tick: world.tick, time: world.time, input: { x: 0, y: 0, action }, field: () => {}, spawn: () => {}, setMotorSpeed: () => {}, setWind: () => {},
      setBodyVelocity: (b, v, w) => world.setBodyVelocity(b, v, w),
    });
    world.step();
  };
  const built = Float64Array.from(x);
  for (let i = 0; i < SETTLE; i++) step(false);
  // Fruit may roll into place.
  const stirred = Math.max(...dishes.filter((i) => scene.colliders.find((c) => c.body === i)!.shape.type === 'box').map((i) => moved(built, i)));
  const laid = Float64Array.from(x);
  for (let i = 0; i < ticks; i++) step(i === 0);
  const fallen = dishes.filter((i) => x[3 * i + 1]! < TABLE - 0.05), standing = dishes.filter((i) => !fallen.includes(i));
  const cloth = scene.bodies.flatMap((b, i) => (b.motion === 'dynamic' && b.inertia[0] === 0 ? [i] : []));
  return {
    standing, fallen, dishes: dishes.length, stirred, energy: world.kineticEnergy(),
    farthest: standing.map((i) => moved(laid, i)).sort((a, b) => a - b)[Math.floor(0.8 * standing.length)] ?? 0,
    clothOnTable: cloth.filter((i) => x[3 * i + 1]! > TABLE).length,
  };
}

describe('the laid table', () => {
  it('keeps nearly all of its dishes when the cloth is pulled fast', () => {
    const { fallen, dishes, farthest, stirred, clothOnTable, energy } = pull(8, 50);
    expect(dishes).toBe(30);
    expect(stirred).toBeLessThan(0.003);
    expect(clothOnTable).toBe(0);
    expect(fallen.length, `${fallen.length} of ${dishes} fell`).toBeLessThanOrEqual(4);
    expect(farthest).toBeLessThan(0.12);
    expect(energy).toBeLessThan(5);
  }, 600_000);
  it('loses them when it is pulled slowly', () => {
    const { fallen, dishes } = pull(1, 120);
    expect(fallen.length, `${fallen.length} of ${dishes} fell`).toBeGreaterThanOrEqual(0.75 * dishes);
  }, 600_000);
});
