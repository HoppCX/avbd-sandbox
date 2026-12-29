// The mail is held together by contact alone. In its largest version most hangs from the four corners, and it must not tear there.
import { expect, test } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { chainmail } from '../../src/scene/scenes/chainmail.ts';

test('the largest chain mail catches the ball without tearing', () => {
  const side = chainmail.options!.find((o) => o.id === 'side')!.max;
  const scene = chainmail.build({ side }), world = new CpuWorld(scene, {}, { precision: 'f32' }), { x } = world.bodies;
  const apart = (a: number, b: number): number => Math.hypot(x[3 * a]! - x[3 * b]!, x[3 * a + 1]! - x[3 * b + 1]!, x[3 * a + 2]! - x[3 * b + 2]!);
  const ball = scene.bodies.length - 1, rings = Array.from({ length: ball }, (_, i) => i);
  // Rings that go through each other at the start are the only ones so close.
  const links = rings.flatMap((a) => rings.filter((b) => b > a && apart(a, b) < 0.25).map((b) => [a, b] as const));
  expect(links).toHaveLength(4 * side * (side - 1));
  let lowest = Infinity;
  for (let tick = 0; tick < 75; tick++) {
    world.step();
    for (const i of rings) if (scene.bodies[i]!.motion === 'dynamic') lowest = Math.min(lowest, x[3 * i + 1]!);
  }
  // Two links of a wire 35 mm thick can be 25 cm apart.
  expect(Math.max(...links.map(([a, b]) => apart(a, b)))).toBeLessThan(0.29);
  // Caught in the air. Mail that lies on the floor is a carpet.
  expect(lowest).toBeGreaterThan(0.35);
}, 300_000);
