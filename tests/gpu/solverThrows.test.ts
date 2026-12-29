// Fast bodies on the whole engine, against the CPU solver. One body and a fixed plate have no visiting order, so both do the same as long as
// their narrowphases pick the same points. Where a clipped face has more than four corners they choose differently.
import { expect, test } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import type { Quat, Vec3 } from '../../src/scene/types.ts';
import { POSE_WORDS, VELOCITY_WORDS } from '../../src/gpu/layout.ts';
import { rotateInv } from '../../src/math/quat.ts';
import { Crossing, throws } from '../unit/avbd-throws.ts';
import { guardDevice, makeWorld, run } from './worldRig.ts';

guardDevice();

const COUNT = 100;
const PARAMS = { gravity: [0, 0, 0] as Vec3, angularDamping: 0 };

for (const [speed, plateMass, most] of [[20, 0, 1], [60, 0, 4], [60, 300, 4]] as const) {
  test(`${speed} m/s at ${plateMass > 0 ? `${plateMass} kg` : 'a fixed plate'}`, async () => {
    const { scene, pairs } = throws(COUNT, speed, plateMass);
    const cpu = new CpuWorld(scene, PARAMS, { order: 'color', precision: 'f32' });
    const gpu = await makeWorld(scene, PARAMS);
    const crossings = pairs.map(() => new Crossing());
    const energyOf = (i: number, vel: Float32Array, poses: Float32Array): number => {
      const b = scene.bodies[i]!;
      if (b.motion !== 'dynamic') return 0;
      const at = i * VELOCITY_WORDS;
      const v = vel.subarray(at, at + 3);
      const w = rotateInv(poses.subarray(i * POSE_WORDS + 4, i * POSE_WORDS + 8) as unknown as Quat, vel.subarray(at + 4, at + 7) as unknown as Vec3);
      return 0.5 * [0, 1, 2].reduce((sum, k) => sum + b.mass * v[k]! ** 2 + b.inertia[k]! * w[k]! ** 2, 0);
    };
    let start: number[] = [];
    let gain = 0;
    const apart = pairs.map(() => 0);
    for (let tick = 0; tick <= 16; tick++) {
      const { poses, velocities } = await gpu.readState();
      const place = (i: number): Vec3 => [...poses.subarray(i * POSE_WORDS, i * POSE_WORDS + 3)] as Vec3;
      const energy = pairs.map(({ plate, shot }) => energyOf(plate, velocities, poses) + energyOf(shot, velocities, poses));
      if (tick === 0) start = energy;
      pairs.forEach(({ plate, shot }, i) => {
        crossings[i]!.look(place(shot), place(plate), poses.slice(plate * POSE_WORDS + 4, plate * POSE_WORDS + 8) as unknown as Quat);
        gain = Math.max(gain, energy[i]! / start[i]! - 1);
        apart[i] = Math.max(apart[i]!, Math.hypot(...cpu.bodies.position(shot).map((x, k) => x - place(shot)[k]!)));
      });
      cpu.step();
      await run(gpu, 1);
    }
    const through = crossings.filter((c) => c.passed).length;
    const off = apart.flatMap((d, i) => (d > 0.01 ? [`${['ball', 'cube', 'chip', 'rod', 'capsule'][(i + 1) % 5]} ${(1000 * d).toFixed(0)}`] : []));
    console.log(`${speed} m/s, plate ${plateMass} kg: ${through} of ${COUNT} through, energy ${gain.toExponential(1)}, more than 10 mm from the CPU: ${off.join(', ')}`);
    expect(gain).toBeLessThan(0.05);
    expect(through).toBeLessThanOrEqual(most);
    if (plateMass === 0) expect(off.length).toBeLessThan(0.2 * COUNT);
  });
}
