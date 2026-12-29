// The tracks of the loader are two closed chains of 32 hinges under six tonnes. On the GPU they have to carry it and drive it as on the CPU.
import { describe, expect, it } from 'vitest';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { loader } from '../../src/scene/scenes/loader-machine.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot } from './worldRig.ts';

describe('track loader', () => {
  guardDevice();
  it('drives three metres and lifts its bucket without losing a track', async () => {
    const b = new SceneBuilder();
    b.ground({ friction: 0.45 });
    const { chassis, bucket, shoes } = loader(b);
    b.params({ substeps: 2 });
    const scene = b.build(), world = await makeWorld(scene), nothing = (): void => {};
    const drive = async (ticks: number, y: number, lift: number): Promise<void> => {
      for (let i = 0; i < ticks; i++) {
        scene.update!({
          tick: 0, time: 0, input: { x: 0, y, action: false, right: { x: 0, y: lift } }, field: nothing, spawn: nothing, setBodyVelocity: nothing,
          setMotorSpeed: (joint, speed) => world.setMotorSpeed(joint, speed), setReelSpeed: (rod, speed) => world.setReelSpeed(rod, speed),
        });
        await run(world, 1);
      }
    };
    await drive(120, 1, 1);
    await drive(60, 0, 0);
    const { pos } = await snapshot(world), stats = await settledStats(world);
    const aside = Math.max(...shoes.map((s) => Math.abs(pos(s)[0] - pos(chassis)[0] - scene.bodies[s]!.pos[0])));
    console.log(`drove ${-pos(chassis)[2].toFixed(2)} m, bucket at ${pos(bucket)[1].toFixed(2)} m, joints ${(stats.maxJointError * 1000).toFixed(2)} mm, shoes ${(aside * 1000).toFixed(1)} mm aside, ${stats.colors} colours`);
    expect(pos(chassis)[2]).toBeLessThan(-3);
    expect(pos(bucket)[1]).toBeGreaterThan(1.2);
    expect(aside).toBeLessThan(0.05);
    expect(stats.maxJointError).toBeLessThan(0.005);
    expect(stats.brokenJoints).toBe(0);
  });
});
