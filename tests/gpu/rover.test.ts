// The rover on the GPU: wishbones, reeled tie rods, hub motors and a course of ramps, as on the CPU.
import { describe, expect, it } from 'vitest';
import { findScene } from '../../src/scene/catalog.ts';
import * as quat from '../../src/math/quat.ts';
import { POSE_WORDS } from '../../src/gpu/layout.ts';
import type { Quat } from '../../src/scene/types.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot } from './worldRig.ts';

describe('rover', () => {
  guardDevice();
  it('drives over the bumps, turns and stays in one piece', async () => {
    const scene = findScene('rover')!.build({}), world = await makeWorld(scene), body = scene.follow!;
    await run(world, 100, { x: 0, y: 1, action: false });
    const there = (await snapshot(world)).pos(body);
    await run(world, 50, { x: -1, y: 1, action: false });
    const { poses, pos } = await snapshot(world), now = pos(body), stats = await settledStats(world);
    const at = body * POSE_WORDS + 4, turn = quat.mul([...poses.subarray(at, at + 4)] as Quat, quat.conj(scene.bodies[body]!.rot));
    const nose = quat.rotate(turn, [0, 0, -1]), up = quat.rotate(turn, [0, 1, 0]);
    console.log(`${(-there[2]).toFixed(2)} m in 100 ticks, then to ${now.map((x) => x.toFixed(2)).join(' ')}, nose ${nose[0].toFixed(2)}, joints ${(stats.maxJointError * 1000).toFixed(2)} mm, ${stats.colors} colours`);
    expect(there[2]).toBeLessThan(-6);
    expect(Math.abs(there[0])).toBeLessThan(0.15);
    expect(nose[0]).toBeLessThan(-0.3);
    expect(up[1]).toBeGreaterThan(0.95);
    expect(stats.maxJointError).toBeLessThan(0.01);
    expect(stats.brokenJoints).toBe(0);
  });
});
