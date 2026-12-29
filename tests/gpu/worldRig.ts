import { afterEach, expect } from 'vitest';
import { acquireDevice, type GpuContext } from '../../src/gpu/device.ts';
import { POSE_WORDS, VELOCITY_WORDS } from '../../src/gpu/layout.ts';
import { GpuWorld } from '../../src/gpu/world.ts';
import type { SceneDef, SceneDesc, SceneRuntime, SolverParams, Vec3 } from '../../src/scene/types.ts';
import type { SimStats } from '../../src/sim/types.ts';
import { deviceErrors } from './helpers.ts';

let shared: Promise<GpuContext> | undefined;
const live: GpuWorld[] = [];

export function testGpu(): Promise<GpuContext> {
  shared ??= acquireDevice().then((gpu) => {
    gpu.device.addEventListener('uncapturederror', (e) => { deviceErrors.push(e.error.message); });
    return gpu;
  });
  return shared;
}

/** The world is destroyed after the test. */
// The window of the tests is as small as that of a phone, where the past gets less memory and is resumed a little less closely.
Object.defineProperty(globalThis, 'screen', { configurable: true, value: { width: 1920, height: 1080 } });

export async function makeWorld(scene: SceneDesc, params: Partial<SolverParams> = {}): Promise<GpuWorld> {
  const world = await GpuWorld.create(await testGpu(), scene, params);
  live.push(world);
  return world;
}

/** Fails the test that caused a validation error, rather than the next one that happens to look. */
export function guardDevice(): void {
  afterEach(async () => {
    for (const w of live.splice(0)) w.destroy();
    await (await testGpu()).device.queue.onSubmittedWorkDone();
    expect(deviceErrors.splice(0)).toEqual([]);
  });
}

/** Steps with the scene's own script, like the app does. The queue is drained now and then, so that readbacks arrive. */
export async function run(world: GpuWorld, ticks: number, input: SceneRuntime['input'] = { x: 0, y: 0, action: false }): Promise<void> {
  const { queue } = (await testGpu()).device;
  const from = runtimeTicks.get(world) ?? 0;
  for (let i = 0; i < ticks; i++) {
    while (world.pending) await new Promise((r) => setTimeout(r, 5));
    const tick = from + i;
    world.scene.update?.({
      tick, time: tick * world.params.dt, input, watched: world.watched, field: (e) => world.field(e), spawn: (s) => void world.spawn(s),
      setBodyVelocity: (b, l, a) => world.setBodyVelocity(b, l, a), setMotorSpeed: (j, s) => world.setMotorSpeed(j, s), setWind: (w) => world.setWind(w),
    });
    world.step();
    if (i % 4 === 3 || i === ticks - 1) await queue.onSubmittedWorkDone();
  }
  runtimeTicks.set(world, from + ticks);
}
const runtimeTicks = new WeakMap<GpuWorld, number>();

/** The world has gone back to the end of this tick, and its script goes on from there. */
export const wentBack = (world: GpuWorld, tick: number): void => void runtimeTicks.set(world, tick);

/** Statistics no older than the last measured tick. */
export async function settledStats(world: GpuWorld): Promise<SimStats> {
  await (await testGpu()).device.queue.onSubmittedWorkDone();
  await new Promise((r) => setTimeout(r, 0));
  return world.stats;
}

export interface Snapshot { poses: Float32Array; velocities: Float32Array; pos(body: number): Vec3; vel(body: number): Vec3; up(body: number): number }

export async function snapshot(world: GpuWorld): Promise<Snapshot> {
  const { poses, velocities } = await world.readState();
  return {
    poses, velocities,
    pos: (i) => [...poses.subarray(i * POSE_WORDS, i * POSE_WORDS + 3)] as Vec3,
    vel: (i) => [...velocities.subarray(i * VELOCITY_WORDS, i * VELOCITY_WORDS + 3)] as Vec3,
    /** World y of the body's local y axis. */
    up: (i) => { const [x, , z] = poses.subarray(i * POSE_WORDS + 4, i * POSE_WORDS + 7); return 1 - 2 * (x! * x! + z! * z!); },
  };
}

export const smallest = (def: SceneDef): Record<string, number> => Object.fromEntries((def.options ?? []).map((o) => [o.id, o.min]));
