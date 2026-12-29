// Every strength of the release joint has a stack of its own to hit, and nothing moves before the arm is loosed.
import { expect, test } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { trebuchet } from '../../src/scene/scenes/trebuchet.ts';

test.for([[1, 7.1], [2, 10.8], [3, 13.7]] as const)('release %i throws the stone at the stack %f m away', ([release, stack]) => {
  const scene = trebuchet.build({ release }), world = new CpuWorld(scene), { x, v, w } = world.bodies;
  const stone = scene.bodies.findIndex((b) => b.mass === 6);
  const idle = { setMotorSpeed() {}, spawn() {}, field() {}, setWind() {}, input: { x: 0, y: 0, action: false } };
  for (let tick = 0; tick < 360; tick++) {
    if (tick === 90) expect(x[3 * stone]).toBeCloseTo(scene.bodies[stone]!.pos[0], 3);
    scene.update!({ ...idle, tick, time: tick * world.params.dt, setBodyVelocity: (body, lin, ang = [0, 0, 0]) => { v.set(lin, 3 * body); w.set(ang, 3 * body); } });
    world.step();
    const struck = scene.bodies.find((b, i) => b.motion === 'dynamic' && b.pos[0] > 5 && x[3 * i]! - b.pos[0] > 0.15);
    if (struck) { expect(struck.pos[0]).toBe(stack); return; }
  }
  throw new Error('The stone has hit nothing.');
});
