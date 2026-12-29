import { afterAll, expect } from 'vitest';
import { WorldBuffers, bvhNodeCount, planCapacities, type Capacities } from '../../src/gpu/buffers.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { AABB_WORDS, PARAMS, POSE_WORDS } from '../../src/gpu/layout.ts';
import { placedHull } from '../../src/math/hull.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import type { BodyDesc, ColliderDesc, Motion, Quat, SceneDesc, Shape, Vec3 } from '../../src/scene/types.ts';
import { deviceErrors } from './helpers.ts';

export type Rng = () => number;
export const between = (r: Rng, lo: number, hi: number): number => lo + (hi - lo) * r();
export const inCube = (r: Rng, half: number): Vec3 => [between(r, -half, half), between(r, -half, half), between(r, -half, half)];

export function randomQuat(r: Rng): Quat {
  const q: Quat = [r() - 0.5, r() - 0.5, r() - 0.5, r() - 0.5];
  const n = Math.hypot(...q);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

export const rotate = (q: Quat, v: Vec3): Vec3 => {
  const [x, y, z, w] = q;
  const t: Vec3 = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [
    v[0] + w * t[0] + y * t[2] - z * t[1],
    v[1] + w * t[1] + z * t[0] - x * t[2],
    v[2] + w * t[2] + x * t[1] - y * t[0],
  ];
};
export const conjugate = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
export const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];

export function randomShape(r: Rng, size: number): Shape {
  const kind = Math.floor(r() * 5);
  if (kind === 0) return { type: 'box', half: [size * between(r, 0.2, 1), size * between(r, 0.2, 1), size * between(r, 0.2, 1)] };
  if (kind === 1) return { type: 'sphere', radius: size };
  if (kind === 2) return { type: 'capsule', radius: size * between(r, 0.2, 0.6), halfLength: size * between(r, 0, 1) };
  if (kind === 3) return { type: 'cylinder', radius: size * between(r, 0.1, 0.8), halfLength: size * between(r, 0.05, 0.6) };
  return randomHull(r, size, 5 + Math.floor(r() * 12));
}

/** Of points near a sphere, so that most of them are corners. */
export function randomHull(r: Rng, size: number, points: number): Shape {
  return placedHull(Array.from({ length: points }, () => { const p = inCube(r, 1), n = Math.hypot(...p) || 1; return p.map((x) => (x / n) * size * between(r, 0.7, 1)) as Vec3; })).shape;
}

/** Minimal scene authoring for these tests. */
export class SceneMaker {
  readonly bodies: BodyDesc[] = [];
  readonly colliders: ColliderDesc[] = [];
  readonly joints: SceneDesc['joints'] = [];

  body(pos: Vec3, motion: Motion = 'dynamic', extra: Partial<BodyDesc> = {}): number {
    return this.bodies.push({
      pos, rot: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], motion, mass: 1, inertia: [1, 1, 1], gravityScale: 1, ...extra,
    }) - 1;
  }

  collider(body: number, shape: Shape, extra: Partial<ColliderDesc> = {}): number {
    return this.colliders.push({
      body, shape, pos: [0, 0, 0], rot: [0, 0, 0, 1], frictionStatic: 0.5, frictionDynamic: 0.5, group: 1, mask: 0xffff, family: 0, ...extra,
    }) - 1;
  }

  solid(pos: Vec3, shape: Shape, motion: Motion = 'dynamic', body: Partial<BodyDesc> = {}, collider: Partial<ColliderDesc> = {}): number {
    const b = this.body(pos, motion, body);
    this.collider(b, shape, collider);
    return b;
  }

  joint(bodyA: number, bodyB: number, collide = false): void {
    this.joints.push({
      bodyA, bodyB, anchorA: [0, 0, 0], anchorB: [0, 0, 0], frameA: [0, 0, 0, 1], frameB: [0, 0, 0, 1], linear: [true, true, true],
      angular: { type: 'free' }, linearStiffness: Infinity, angularStiffness: Infinity, breakForce: Infinity, breakTorque: Infinity, collide,
    });
  }

  scene(): SceneDesc {
    return {
      bodies: this.bodies, colliders: this.colliders, joints: this.joints, visuals: [], materials: [], springs: [], tets: [], surfaces: [],
      camera: { target: [0, 0, 0], distance: 10, yaw: 0, pitch: 0 }, params: {}, spawnHeadroom: 0,
    };
  }
}

export function makeBuffers(device: GPUDevice, scene: SceneDesc, caps: Partial<Capacities> = {}): WorldBuffers {
  const plan = planCapacities(scene, device.limits.maxStorageBufferBindingSize, { manifoldsPerCollider: 0.1, pairsPerCollider: 40 });
  return new WorldBuffers(device, scene, { ...plan, ...caps }, DEFAULT_PARAMS);
}

export function submit(device: GPUDevice, record: (pass: GPUComputePassEncoder) => void): void {
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  record(pass);
  pass.end();
  device.queue.submit([encoder.finish()]);
}

export interface Tree {
  count: number;
  leafCount: number;
  /** Per collider: lo.xyz, tag, hi.xyz, tag. */
  aabbs: Float32Array;
  nodes: Float32Array;
  leaves: Uint32Array;
  margins: Float32Array;
}

export async function readTree(device: GPUDevice, b: WorldBuffers): Promise<Tree> {
  const count = b.paramWords.u[PARAMS.colliderCount]!, leafCount = b.paramWords.u[PARAMS.bvhLeafCount]!;
  const [aabbs, nodes, leaves, poses] = await Promise.all([
    readBuffer(device, b.aabbs), readBuffer(device, b.bvh, 0, bvhNodeCount(leafCount) * AABB_WORDS * 4),
    readBuffer(device, b.leaves, 0, leafCount * 4), readBuffer(device, b.poses),
  ]);
  const p = new Float32Array(poses);
  return {
    count, leafCount, aabbs: new Float32Array(aabbs), nodes: new Float32Array(nodes), leaves: new Uint32Array(leaves),
    margins: Float32Array.from({ length: b.caps.bodies }, (_, i) => p[i * POSE_WORDS + 3]!),
  };
}

export function boxOf(boxes: Float32Array, i: number): { lo: Vec3; hi: Vec3 } {
  const at = i * AABB_WORDS;
  return { lo: [boxes[at]!, boxes[at + 1]!, boxes[at + 2]!], hi: [boxes[at + 4]!, boxes[at + 5]!, boxes[at + 6]!] };
}

export function overlap(boxes: Float32Array, i: number, other: Float32Array, j: number): boolean {
  const a = i * AABB_WORDS, b = j * AABB_WORDS;
  for (let k = 0; k < 3; k++) if (!(boxes[a + k]! <= other[b + 4 + k]! && other[b + k]! <= boxes[a + 4 + k]!)) return false;
  return true;
}

export function failOnDeviceErrors(): void {
  afterAll(() => { expect(deviceErrors).toEqual([]); });
}
