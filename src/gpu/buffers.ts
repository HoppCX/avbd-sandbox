import type { JointDesc, SceneDesc, Shape, SolverParams, SpringDesc } from '../scene/types.ts';
import {
  AABB_WORDS, BODY_WORDS, BF, BODY, CNT, COLLIDER, COLLIDER_WORDS, IA, JOINT_WORDS, MANIFOLD_WORDS, NONE, PARAMS, PARAMS_WORDS,
  POSE_WORDS, SPRING_WORDS, TET_WORDS, TRIANGLE_WORDS, VELOCITY_WORDS, Words, buildExclusions, buildStaticAdjacency, packParams, packScene, type PackedScene,
} from './layout.ts';
import { LARGEST_HULL } from '../math/hull.ts';
import { HullTable } from './hulls.ts';

export interface Capacities {
  bodies: number;
  colliders: number;
  planes: number;
  joints: number;
  springs: number;
  /** Bend elements count, too. */
  tets: number;
  pairs: number;
  manifolds: number;
  /** Triangles of solid surfaces, and pairs of colliders with them. */
  triangles: number;
  meshPairs: number;
  staticAdjacency: number;
  /** vec4f for the records of hulls, behind the colliders in their buffer. */
  hulls: number;
  /** Power of four >= colliders. */
  bvhLeaves: number;
  /** Slots of the table of last step's manifolds, a power of two. */
  hash: number;
}

export function nextPow2(n: number): number { return 2 ** Math.ceil(Math.log2(Math.max(1, n))); }
export function nextPow4(n: number): number { return 4 ** Math.ceil(Math.log2(Math.max(1, n)) / 2 - 1e-9); }

/** Total nodes of the implicit 4-ary tree: leaves first, then each coarser level, root last. */
export function bvhNodeCount(leaves: number): number {
  let total = 0;
  for (let n = leaves; ; n /= 4) { total += n; if (n === 1) return total; }
}

export interface CapacityHints {
  /**
   * Average candidate pairs / manifolds per collider. Defaults suit dense piles of boxes: a grid of touching cubes has 13 pairs each, and the ring
   * wall of Fig. 1 has up to 6.1 manifolds per block while it settles. Too small a plan loses contacts until larger buffers are ready, and
   * keeps the old and the new ones in memory for that time.
   */
  pairsPerCollider?: number;
  manifoldsPerCollider?: number;
}

/** Links whose failure is remembered until the next tick. Beyond that they still break, but nobody hears of it. */
export const BREAK_LOG = 1023;

/**
 * vec4f for the hulls that visitors add, 512 kB: two hundred rocks of different sizes in the world at once, or a thousand wedges. GpuWorld.keepHull uses
 * the room of those that are gone again. No body needs more than LARGEST_HULL.
 */
const SPARE_HULLS = 32_768;

function hullsIn(scene: SceneDesc): HullTable {
  const table = new HullTable();
  for (const { shape } of [...scene.colliders, ...scene.visuals]) if (shape.type === 'hull') table.add(shape.points);
  return table;
}

const fitter = (maxBinding: number) => (want: number, words: number): number => Math.floor(Math.min(want, maxBinding / (words * 4)));

/** More room for what overflowed. Returns the same numbers when the device cannot bind larger buffers. */
export function growCapacities(caps: Capacities, want: { pairs: number; manifolds: number; meshPairs: number }, maxBinding: number): Capacities {
  const fit = fitter(maxBinding);
  const manifolds = Math.max(caps.manifolds, fit(want.manifolds, MANIFOLD_WORDS));
  // A single indirect dispatch reaches 65535 workgroups of 64 pairs.
  return {
    ...caps, pairs: Math.max(caps.pairs, Math.min(fit(want.pairs, 2), 65535 * 64)), manifolds, hash: nextPow2(manifolds * 2),
    meshPairs: Math.max(caps.meshPairs, Math.min(fit(want.meshPairs, 2), 65535 * 64)),
  };
}

export function planCapacities(scene: SceneDesc, maxBinding: number, hints: CapacityHints = {}): Capacities {
  const spare = scene.spawnHeadroom ?? 2048;
  const solid = scene.colliders.filter((c) => c.shape.type !== 'plane').length;
  const colliders = Math.max(1, solid + spare);
  const fit = fitter(maxBinding);
  const manifolds = fit(Math.max(1024, Math.ceil(colliders * (hints.manifoldsPerCollider ?? 7))), MANIFOLD_WORDS);
  const triangles = scene.surfaces.reduce((n, s) => n + (s.solid ? s.triangles.length / 3 : 0), 0);
  const joints = scene.joints.length + 256, springs = scene.springs.length + 512, tets = Math.max(1, scene.tets.length + (scene.bends?.length ?? 0));
  return {
    bodies: scene.bodies.length + spare,
    colliders,
    // The number is part of the code of a kernel. One number for all ordinary scenes is one kernel to compile.
    planes: Math.max(8, scene.colliders.length - solid),
    joints, springs, tets,
    pairs: fit(Math.max(4096, Math.ceil(colliders * (hints.pairsPerCollider ?? 16))), 2),
    manifolds,
    triangles, meshPairs: triangles > 0 ? fit(4096 + 6 * triangles, 2) : 0,
    staticAdjacency: 2 * joints + 2 * springs + 4 * tets,
    hulls: hullsIn(scene).size + Math.min(SPARE_HULLS, spare * LARGEST_HULL),
    bvhLeaves: nextPow4(colliders),
    hash: nextPow2(manifolds * 2),
  };
}

/** Where the records of hulls begin in the collider buffer, in vec4f. */
export const hullBase = (caps: Pick<Capacities, 'colliders'>): number => (caps.colliders * COLLIDER_WORDS) / 4;

/** Owns every simulation buffer. Passes receive this object and bind what they need. */
export class WorldBuffers {
  readonly params: GPUBuffer;
  /** 2N poses: live, then Jacobi scratch. */
  readonly poses: GPUBuffer;
  readonly velocities: GPUBuffer;
  readonly bodies: GPUBuffer;
  readonly colliders: GPUBuffer;
  readonly planes: GPUBuffer;
  /** Per collider, grown by the speculative margin. */
  readonly aabbs: GPUBuffer;
  readonly keys: GPUBuffer;
  /** Collider index per sorted leaf. Entries past colliderCount are NONE. */
  readonly leaves: GPUBuffer;
  readonly keysAlt: GPUBuffer;
  readonly leavesAlt: GPUBuffer;
  /** Implicit 4-ary tree, see bvhNodeCount. */
  readonly bvh: GPUBuffer;
  /** vec2u collider indices; box-box from the front, everything else from the back. */
  readonly pairs: GPUBuffer;
  readonly counters: GPUBuffer;
  readonly indirect: GPUBuffer;
  /** Swapped every substep: [current] is written by the narrowphase, [1 - current] holds last step's warm-start data. */
  readonly manifolds: readonly [GPUBuffer, GPUBuffer];
  readonly hash: GPUBuffer;
  /** [static offsets | static entries | contact offsets | contact entries | exclusion offsets | exclusion entries], word offsets in Params. */
  readonly adjacency: GPUBuffer;
  /** Colour per body, 2N words so that a round can read one half and write the other. */
  readonly colors: GPUBuffer;
  /** 64 header words (start offset of each colour), then body indices grouped by colour. */
  readonly order: GPUBuffer;
  readonly joints: GPUBuffer;
  readonly springs: GPUBuffer;
  readonly tets: GPUBuffer;
  /** [triangles of solid surfaces | pairs of colliders with them], see wgsl/late/mesh.wgsl. */
  readonly mesh: GPUBuffer;
  /** Links that gave way lately: a count, then an entry each (wgsl/break_log.wgsl). Emptied by whoever reads it, passes/impacts.ts. */
  readonly breaks: GPUBuffer;

  readonly paramWords = new Words(PARAMS_WORDS);
  readonly packed: PackedScene;
  /** Shapes that ask for kernels of their own. Once there has been one, there may always be another. */
  readonly holds = { hulls: false, cylinders: false };

  constructor(readonly device: GPUDevice, readonly scene: SceneDesc, readonly caps: Capacities, params: SolverParams) {
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    const make = (label: string, words: number, usage: number = S): GPUBuffer => device.createBuffer({ label, size: Math.max(16, words * 4), usage });
    const h = params.dt / params.substeps;
    const packed = (this.packed = packScene(scene, h, hullBase(caps)));
    const n = scene.bodies.length;
    for (const { shape } of scene.colliders) this.hold(shape);

    this.params = make('params', PARAMS_WORDS, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
    this.poses = make('poses', caps.bodies * 2 * POSE_WORDS);
    this.velocities = make('velocities', caps.bodies * VELOCITY_WORDS);
    this.bodies = make('bodies', caps.bodies * BODY_WORDS);
    this.colliders = make('colliders', caps.colliders * COLLIDER_WORDS + caps.hulls * 4);
    this.planes = make('planes', caps.planes * COLLIDER_WORDS, S | GPUBufferUsage.UNIFORM);
    this.aabbs = make('aabbs', caps.colliders * AABB_WORDS);
    this.keys = make('keys', caps.bvhLeaves);
    this.leaves = make('leaves', caps.bvhLeaves);
    this.keysAlt = make('keysAlt', caps.bvhLeaves);
    this.leavesAlt = make('leavesAlt', caps.bvhLeaves);
    this.bvh = make('bvh', bvhNodeCount(caps.bvhLeaves) * AABB_WORDS);
    this.pairs = make('pairs', caps.pairs * 2);
    this.counters = make('counters', CNT.COUNT);
    this.indirect = make('indirect', IA.COUNT * 4, S | GPUBufferUsage.INDIRECT);
    this.manifolds = [make('manifolds0', caps.manifolds * MANIFOLD_WORDS), make('manifolds1', caps.manifolds * MANIFOLD_WORDS)];
    this.hash = make('hash', 1 + caps.hash);
    // Two words for every body of a contact, and one with a triangle has four of them.
    const contactEntries = (caps.triangles > 0 ? 8 : 4) * caps.manifolds;
    this.adjacency = make('adjacency', 3 * (caps.bodies + 1) + caps.staticAdjacency + contactEntries + 2 * caps.joints + 3 * caps.triangles);
    this.colors = make('colors', caps.bodies * 2);
    this.order = make('order', 64 + caps.bodies);
    this.joints = make('joints', caps.joints * JOINT_WORDS);
    this.springs = make('springs', caps.springs * SPRING_WORDS);
    this.tets = make('tets', caps.tets * TET_WORDS);
    this.mesh = make('mesh', caps.triangles * TRIANGLE_WORDS + 2 * caps.meshPairs);
    this.breaks = make('breaks', 1 + BREAK_LOG);

    const q = device.queue;
    q.writeBuffer(this.poses, 0, packed.poses.f);
    q.writeBuffer(this.velocities, 0, packed.velocities.f);
    // Unused slots must read as dead bodies and disabled colliders.
    const bodies = new Words(caps.bodies * BODY_WORDS);
    bodies.f.set(packed.bodies.f);
    for (let i = n; i < caps.bodies; i++) bodies.u[i * BODY_WORDS + BODY.flags] = BF.DEAD;
    q.writeBuffer(this.bodies, 0, bodies.f);
    const colliders = new Words(caps.colliders * COLLIDER_WORDS);
    colliders.f.set(packed.colliders.f);
    for (let i = packed.colliderCount; i < caps.colliders; i++) colliders.u[i * COLLIDER_WORDS + COLLIDER.shape] = NONE;
    q.writeBuffer(this.colliders, 0, colliders.f);
    if (packed.hulls.size > 0) q.writeBuffer(this.colliders, hullBase(caps) * 16, packed.hulls.data());
    q.writeBuffer(this.planes, 0, packed.planes.f);
    q.writeBuffer(this.joints, 0, packed.joints.f);
    q.writeBuffer(this.springs, 0, packed.springs.f);
    q.writeBuffer(this.tets, 0, packed.tets.f);
    q.writeBuffer(this.mesh, 0, packed.triangles.f);

    const u = this.paramWords.u;
    u[PARAMS.bodyCount] = n;
    u[PARAMS.colliderCount] = packed.colliderCount;
    u[PARAMS.planeCount] = packed.planeCount;
    u[PARAMS.jointCount] = scene.joints.length;
    u[PARAMS.springCount] = scene.springs.length;
    u[PARAMS.tetCount] = packed.tetCount;
    u[PARAMS.bendCount] = scene.bends?.length ?? 0;
    u[PARAMS.colorLimit] = 31;
    u[PARAMS.pairCapacity] = caps.pairs;
    u[PARAMS.manifoldCapacity] = caps.manifolds;
    u[PARAMS.hashMask] = caps.hash - 1;
    u[PARAMS.bvhLeafCount] = nextPow4(packed.colliderCount);
    u[PARAMS.adjStaticOffsets] = 0;
    u[PARAMS.adjStaticEntries] = caps.bodies + 1;
    u[PARAMS.adjContactOffsets] = caps.bodies + 1 + caps.staticAdjacency;
    u[PARAMS.adjContactEntries] = 2 * (caps.bodies + 1) + caps.staticAdjacency;
    u[PARAMS.adjExcludeOffsets] = u[PARAMS.adjContactEntries]! + contactEntries;
    u[PARAMS.adjExcludeEntries] = u[PARAMS.adjExcludeOffsets]! + caps.bodies + 1;
    u[PARAMS.triangleCount] = packed.mesh.count;
    u[PARAMS.adjTriangles] = u[PARAMS.adjExcludeEntries]! + 2 * caps.joints;
    u[PARAMS.meshPairs] = caps.triangles * TRIANGLE_WORDS;
    u[PARAMS.meshPairCapacity] = caps.meshPairs;
    u[PARAMS.grabBody] = NONE;
    packParams(this.paramWords, params);
    this.uploadParams();
    this.uploadStaticAdjacency();
  }

  /** For kernels that know about contacts with triangles. Those of worlds without solid surfaces are compiled without it. */
  get meshDefines(): { MESH: string } { return { MESH: String(this.caps.triangles > 0) }; }

  /** Call for every collider that is added. */
  hold(shape: Shape): void {
    this.holds.hulls ||= shape.type === 'hull';
    this.holds.cylinders ||= shape.type === 'cylinder';
  }

  uploadParams(): void {
    this.device.queue.writeBuffer(this.params, 0, this.paramWords.f);
  }

  /** Call again after joints or springs are added at runtime, and LinkEditor.settleExclusions after that. */
  uploadStaticAdjacency(
    joints: readonly Pick<JointDesc, 'bodyA' | 'bodyB' | 'collide'>[] = this.scene.joints,
    springs: readonly Pick<SpringDesc, 'bodyA' | 'bodyB'>[] = this.scene.springs,
    tets = this.packed.liveTets,
  ): void {
    const put = (at: number, words: Uint32Array): void => {
      if (words.length > 0) this.device.queue.writeBuffer(this.adjacency, this.paramWords.u[at]! * 4, words as Uint32Array<ArrayBuffer>);
    };
    const links = buildStaticAdjacency(this.caps.bodies, joints, springs, tets, this.scene.bends);
    put(PARAMS.adjStaticOffsets, links.offsets);
    put(PARAMS.adjStaticEntries, links.entries);
    const exclusions = buildExclusions(this.caps.bodies, joints);
    put(PARAMS.adjExcludeOffsets, exclusions.offsets);
    put(PARAMS.adjExcludeEntries, exclusions.entries);
    put(PARAMS.adjTriangles, this.packed.mesh.corners);
  }

  destroy(): void {
    for (const value of Object.values(this)) if (value instanceof GPUBuffer) value.destroy();
    this.manifolds.forEach((b) => b.destroy());
  }
}
