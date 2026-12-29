import type { ColliderDesc, JointDesc, MaterialDesc, Quat, SceneDesc, SolverParams, SpringDesc, Vec3, VisualDesc } from '../scene/types.ts';
import type { Snapshot } from '../sim/types.ts';
import type { WorldBuffers } from './buffers.ts';
import { JF, JOINT, JOINT_WORDS, PARAMS, POSE_WORDS, SF, SPRING, SPRING_WORDS, VELOCITY_WORDS } from './layout.ts';
import type { Roster } from './roster.ts';

/**
 * Copies the state of a world for the processor, in one command buffer and without waiting for it. The lists of who is in the world are taken at the
 * same moment, so they fit however much later the answer comes. Null when the world or the device is gone by then.
 */
export async function takeSnapshot(
  device: GPUDevice, buffers: WorldBuffers, roster: Roster, scene: SceneDesc, materials: MaterialDesc[], params: Readonly<SolverParams>,
): Promise<Snapshot | null> {
  const { u } = buffers.paramWords, bodies = u[PARAMS.bodyCount]!;
  const parts = [
    { from: buffers.poses, words: bodies * POSE_WORDS }, { from: buffers.velocities, words: bodies * VELOCITY_WORDS },
    { from: buffers.joints, words: roster.joints.length * JOINT_WORDS }, { from: buffers.springs, words: roster.springs.length * SPRING_WORDS },
  ];
  const staging = device.createBuffer({ label: 'snapshot', size: 4 * parts.reduce((sum, p) => sum + p.words, 0), usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = device.createCommandEncoder({ label: 'snapshot' });
  const at: number[] = [];
  let end = 0;
  for (const { from, words } of parts) {
    at.push(end);
    if (words > 0) enc.copyBufferToBuffer(from, 0, staging, 4 * end, 4 * words);
    end += words;
  }
  device.queue.submit([enc.finish()]);

  const jointList = [...roster.joints], springList = [...roster.springs], colliders: ColliderDesc[] = [...scene.colliders], visuals: VisualDesc[] = [...scene.visuals];
  for (const spawned of roster.spawned) {
    if (!spawned) continue;
    const { solid, material } = spawned;
    colliders.push(solid);
    visuals.push({ body: solid.body, shape: solid.shape, pos: solid.pos, rot: solid.rot, material });
  }
  const taken = { bodies: [...roster.bodies], removed: new Set(roster.removed), colliders, visuals, materials, params };

  try {
    await staging.mapAsync(GPUMapMode.READ);
  } catch {
    staging.destroy();
    return null;
  }
  const bytes = staging.getMappedRange().slice(0);
  staging.destroy();
  const f = new Float32Array(bytes), w = new Uint32Array(bytes);
  const vector = (i: number): Vec3 => [f[i]!, f[i + 1]!, f[i + 2]!];
  const turn = (i: number): Quat => [f[i]!, f[i + 1]!, f[i + 2]!, f[i + 3]!];
  const joints = jointList.map((j, i): JointDesc | null => {
    const o = at[2]! + i * JOINT_WORDS;
    if (w[o + JOINT.flags]! & JF.BROKEN) return null;
    const { angular } = j, motor = angular.type === 'hinge' ? angular.motor : undefined;
    const now: JointDesc = motor ? { ...j, angular: { ...angular, type: 'hinge', motor: { ...motor, speed: f[o + JOINT.motorSpeed]! } } } : j;
    // Where a link made at run time is fastened was found out on the GPU.
    return i < scene.joints.length ? now : { ...now, anchorA: vector(o + JOINT.rA), anchorB: vector(o + JOINT.rB), frameA: turn(o + JOINT.qA), frameB: turn(o + JOINT.qB) };
  });
  const springs = springList.map((s, i): SpringDesc | null => {
    const o = at[3]! + i * SPRING_WORDS;
    if (w[o + SPRING.flags]! & SF.BROKEN) return null;
    return i < scene.springs.length && Math.fround(s.rest) === f[o + SPRING.rest] ? s : { ...s, rest: f[o + SPRING.rest]! };
  });
  return {
    ...taken, joints, springs, poses: f.subarray(0, at[1]), velocities: f.subarray(at[1], at[2]), tets: scene.tets, surfaces: scene.surfaces, ...(scene.bends && { bends: scene.bends }),
    ...(scene.follow !== undefined && { follow: scene.follow }), ...(scene.spawnHeadroom !== undefined && { spawnHeadroom: scene.spawnHeadroom }),
  };
}
