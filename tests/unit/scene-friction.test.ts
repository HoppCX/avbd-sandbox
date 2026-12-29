// The plate of Fig. 11 claims to know where each block stops. So does its caption, to the centimetre.
import { expect, test } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { friction } from '../../src/scene/scenes/friction.ts';

test('the sliding blocks stop half a time step short of their marks', () => {
  const scene = friction.build({}), world = new CpuWorld(scene), { dt } = world.params;
  const blocks = scene.bodies.flatMap((b, i) => (b.motion === 'dynamic' ? [i] : []));
  const marks = scene.visuals.flatMap(({ body, shape, pos }) => (shape.type === 'box' && scene.bodies[body]!.motion === 'static' ? [{ x: pos[0], front: pos[2] + shape.half[2] }] : []));
  for (let i = 0; i < 7.5 / dt; i++) world.step();
  for (const i of blocks) {
    const { shape } = scene.visuals.find((v) => v.body === i)!, [x, , z] = world.bodies.x.subarray(3 * i, 3 * i + 3);
    const mark = marks.find((m) => Math.abs(m.x - scene.bodies[i]!.pos[0]) < 0.01 && m.front < 7)!;
    expect(x).toBeCloseTo(mark.x, 2);
    if (shape.type !== 'box') throw new Error('not a block');
    // Implicit Euler brakes at the start of each step: v dt / 2 less than v^2 / 2 mu g.
    expect(z! - shape.half[2] - mark.front).toBeCloseTo((7 * dt) / 2, 2);
  }
});
