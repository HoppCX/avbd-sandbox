// A hand-posed world for looking at the renderer without a solver: same buffers, no physics. Tests use it too.

import {
  AABB_WORDS, BF, BODY, BODY_WORDS, CNT, CONTACT, JF, ANG_MODE, JOINT, JOINT_WORDS, MANIFOLD, MANIFOLD_WORDS, NONE, PARAMS, SF, SPRING, SPRING_WORDS, Words,
} from '../../src/gpu/layout.ts';
import { WorldBuffers, planCapacities } from '../../src/gpu/buffers.ts';
import { compiled } from '../../src/gpu/compile.ts';
import { Broadphase } from '../../src/gpu/passes/broadphase.ts';
import type { ColliderDesc, MaterialDesc, Quat, SceneDesc, Shape, SpringMode, Vec3, VisualShape } from '../../src/scene/types.ts';
import { DEFAULT_SHEER } from '../../src/gpu/render-data.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import { HullTable } from '../../src/gpu/hulls.ts';
import { visualDims } from '../../src/gpu/render-data.ts';
import { placedHull } from '../../src/math/hull.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import { srgbToLinear } from '../../src/render/color.ts';
import type { RenderSurface, RenderWorld } from '../../src/sim/types.ts';

const IDENTITY: Quat = [0, 0, 0, 1];

export const axisAngle = (axis: Vec3, angle: number): Quat => {
  const l = Math.hypot(...axis), s = Math.sin(angle / 2) / l;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
};

export const hex = (h: string): Vec3 => {
  const n = Number.parseInt(h.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

/** Deterministic noise in 0..1. */
export const random = (seed: number): (() => number) => {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
};

interface SheetDesc { triangles: number[]; uvs?: number[]; tears?: number[]; size?: [number, number]; material: number; doubleSided: boolean }
export interface ContactDesc { a: number; b: number; n: Vec3; points: { rA: Vec3; force: number }[] }

export class SyntheticWorld {
  readonly positions: Vec3[] = [];
  readonly rotations: Quat[] = [];
  readonly previous = new Map<number, { pos: Vec3; rot: Quat }>();
  readonly flags: number[] = [];
  readonly infos: [number, number, number, number][] = [];
  readonly visuals: { body: number; shape: VisualShape; material: number; pos: Vec3; rot: Quat }[] = [];
  readonly materials: MaterialDesc[] = [];
  readonly springs: { a: number; b: number; rA: Vec3; rB: Vec3; rest: number; radius: number; material: number; mode: SpringMode; broken: boolean }[] = [];
  readonly sheets: SheetDesc[] = [];
  readonly joints: { a: number; b: number; rA: Vec3; rB: Vec3; peak: number; hinge: boolean }[] = [];
  readonly contacts: ContactDesc[] = [];
  groundY: number | null = 0;

  material(m: MaterialDesc | string): number { return this.materials.push(typeof m === 'string' ? { color: hex(m) } : m) - 1; }

  body(pos: Vec3, rot: Quat = IDENTITY, flags: number = BF.DYNAMIC): number {
    this.positions.push(pos); this.rotations.push(rot); this.flags.push(flags);
    const i = this.positions.length - 1;
    this.infos.push([0, 0, i % 13, 1e-4]);
    return i;
  }

  add(shape: VisualShape, material: number, pos: Vec3, rot: Quat = IDENTITY, flags: number = BF.DYNAMIC): number {
    const body = this.body(pos, rot, flags);
    this.visuals.push({ body, shape, material, pos: [0, 0, 0], rot: IDENTITY });
    return body;
  }

  box(half: Vec3, material: number, pos: Vec3, rot: Quat = IDENTITY, flags: number = BF.DYNAMIC): number {
    return this.add({ type: 'box', half }, material, pos, rot, flags);
  }

  /** The convex hull of these points, placed so that they lie where they would if they were given in the frame `pos`, `rot`. */
  hull(points: readonly Vec3[], material: number, pos: Vec3, rot: Quat = IDENTITY): number {
    const own = placedHull(points);
    return this.add(own.shape, material, v3.add(pos, quat.rotate(rot, own.pos)), quat.mul(rot, own.rot));
  }

  spring(a: number, b: number, radius: number, material: number, mode: SpringMode = 'rope', rest = 0): number {
    return this.springs.push({ a, b, rA: [0, 0, 0], rB: [0, 0, 0], rest, radius, material, mode, broken: false }) - 1;
  }

  /** A grid of particles; `place(u, v)` with u, v in 0..1. Returns the first body index. */
  sheet(nu: number, nv: number, material: number, place: (u: number, v: number) => Vec3, doubleSided = true, uvs = true): number {
    const first = this.positions.length;
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) this.body(place(i / nu, j / nv), IDENTITY, BF.DYNAMIC | BF.PARTICLE);
    const triangles: number[] = [], uv: number[] = [];
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const at = (di: number, dj: number): number => first + (j + dj) * (nu + 1) + i + di;
        const corners = (i + j) % 2 === 0 ? [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]] : [[0, 0], [1, 0], [0, 1], [1, 0], [1, 1], [0, 1]];
        for (const [di, dj] of corners as [number, number][]) { triangles.push(at(di, dj)); uv.push((i + di) / nu, (j + dj) / nv); }
      }
    }
    this.sheets.push({ triangles, material, doubleSided, ...(uvs ? { uvs: uv } : {}) });
    return first;
  }

  /** Hidden springs along all edges of the latest sheet, a grid of nu cells across, broken where `broken` says so of two vertices (i, j). */
  weave(nu: number, size: [number, number], broken: (a: [number, number], b: [number, number]) => boolean): void {
    const sheet = this.sheets.at(-1)!, first = Math.min(...sheet.triangles), known = new Map<string, number>();
    const at = (body: number): [number, number] => [(body - first) % (nu + 1), Math.floor((body - first) / (nu + 1))];
    sheet.size = size;
    sheet.tears = sheet.triangles.map((a, i) => {
      const b = sheet.triangles[i % 3 === 2 ? i - 2 : i + 1]!, key = [Math.min(a, b), Math.max(a, b)].join();
      let spring = known.get(key);
      if (spring === undefined) {
        known.set(key, (spring = this.spring(a, b, 0, sheet.material)));
        this.springs[spring]!.broken = broken(at(a), at(b));
      }
      return spring;
    });
  }

  build(device: GPUDevice): SyntheticRenderWorld { return new SyntheticRenderWorld(device, this); }
}

function packPoses(world: SyntheticWorld, previous: boolean): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.max(1, world.positions.length) * 8);
  world.positions.forEach((p, i) => {
    const before = previous ? world.previous.get(i) : undefined;
    out.set(before?.pos ?? p, i * 8);
    out.set(before?.rot ?? world.rotations[i]!, i * 8 + 4);
  });
  return out;
}

const SHAPE_CODE = { box: 0, sphere: 1, capsule: 2, plane: 3, cylinder: 4, torus: 5, hull: 7 } as const;
export class SyntheticRenderWorld implements RenderWorld {
  generation = 1;
  posesPrev: GPUBuffer;
  posesCurr: GPUBuffer;
  readonly bodyCapacity: number;
  readonly bodies: GPUBuffer;
  readonly visuals: GPUBuffer;
  readonly hulls: GPUBuffer | null;
  visualCount: number;
  readonly materials: GPUBuffer;
  readonly materialCount: number;
  readonly bodyInfo: GPUBuffer;
  readonly surfaces: RenderSurface[];
  readonly springs: GPUBuffer | null;
  readonly springCount: number;
  readonly joints: { buffer: GPUBuffer; count: number } | null;
  readonly contacts: { manifolds: GPUBuffer; counters: GPUBuffer } | null;
  bvh: RenderWorld['bvh'];
  groundY: number | null;
  private readonly owned: GPUBuffer[] = [];
  private tree: { buffers: WorldBuffers; broadphase: Broadphase } | null = null;

  constructor(private readonly device: GPUDevice, readonly source: SyntheticWorld) {
    const w = source;
    const n = w.positions.length;
    this.bodyCapacity = Math.max(1, n);
    this.posesPrev = this.upload('posesPrev', packPoses(w, true));
    this.posesCurr = this.upload('posesCurr', packPoses(w, false));
    const bodies = new Words(this.bodyCapacity * BODY_WORDS);
    w.flags.forEach((f, i) => { bodies.u[i * BODY_WORDS + BODY.flags] = f; bodies.f[i * BODY_WORDS + BODY.mass] = f & BF.DYNAMIC ? 1 : 0; });
    this.bodies = this.upload('bodies', bodies.f);
    this.bodyInfo = this.upload('bodyInfo', new Float32Array(w.infos.flat()));

    const hulls = new HullTable();
    const visuals = new Words(Math.max(1, w.visuals.length) * 16);
    w.visuals.forEach((v, i) => {
      visuals.f.set(v.pos, i * 16);
      visuals.f.set(v.rot, i * 16 + 4);
      visuals.f.set(visualDims(v.shape, v.shape.type === 'hull' ? hulls.add(v.shape.points) : 0), i * 16 + 8);
      visuals.u.set([v.body, SHAPE_CODE[v.shape.type], v.material, 0], i * 16 + 12);
    });
    this.visuals = this.upload('visuals', visuals.f);
    this.visualCount = w.visuals.length;
    this.hulls = hulls.size > 0 ? this.upload('hulls', hulls.data()) : null;

    const materials = new Words(Math.max(1, w.materials.length) * 8);
    w.materials.forEach((m, i) => {
      materials.f.set([...m.color.map(srgbToLinear), m.roughness ?? 0.6, m.metalness ?? 0, m.emissive ?? 0], i * 8);
      materials.u[i * 8 + 6] = m.pattern ?? 0;
      materials.f[i * 8 + 7] = m.sheer ?? DEFAULT_SHEER;
    });
    this.materials = this.upload('materials', materials.f);
    this.materialCount = w.materials.length;

    const springs = new Words(Math.max(1, w.springs.length) * SPRING_WORDS);
    w.springs.forEach((s, i) => {
      const at = i * SPRING_WORDS;
      springs.u.set([s.a, s.b, { spring: SF.SPRING, rope: SF.ROPE, rod: SF.ROD }[s.mode] | (s.broken ? SF.BROKEN : 0), s.material], at);
      springs.f.set(s.rA, at + SPRING.rA); springs.f.set(s.rB, at + SPRING.rB);
      springs.f[at + SPRING.rest] = s.rest; springs.f[at + SPRING.radius] = s.radius;
    });
    this.springs = w.springs.length > 0 ? this.upload('springs', springs.f) : null;
    this.springCount = w.springs.length;

    this.surfaces = w.sheets.map((s) => ({
      triangles: this.upload('triangles', new Uint32Array(s.triangles)), triangleCount: s.triangles.length / 3,
      tearSprings: s.tears ? this.upload('tears', new Uint32Array(s.tears)) : null,
      uvs: s.uvs ? this.upload('uvs', new Float32Array(s.uvs)) : null, size: s.size, material: s.material, doubleSided: s.doubleSided,
    }));

    const joints = new Words(Math.max(1, w.joints.length) * JOINT_WORDS);
    w.joints.forEach((j, i) => {
      const at = i * JOINT_WORDS;
      joints.u.set([j.a, j.b, (j.hinge ? ANG_MODE.hinge : ANG_MODE.free) << JF.ANG_SHIFT], at);
      joints.f.set(j.rA, at + JOINT.rA); joints.f.set(j.rB, at + JOINT.rB);
      joints.f.set(IDENTITY, at + JOINT.qA); joints.f.set(IDENTITY, at + JOINT.qB);
      joints.f[at + JOINT.peak] = j.peak;
    });
    this.joints = w.joints.length > 0 ? { buffer: this.upload('joints', joints.f), count: w.joints.length } : null;

    const manifolds = new Words(Math.max(1, w.contacts.length) * MANIFOLD_WORDS);
    w.contacts.forEach((c, i) => {
      const at = i * MANIFOLD_WORDS;
      manifolds.u.set([c.a, c.b, 0, 0], at);
      manifolds.f.set(c.n, at + MANIFOLD.n);
      manifolds.u[at + MANIFOLD.count] = c.points.length;
      c.points.forEach((p, k) => {
        const q = at + MANIFOLD.contacts + k * 16;
        manifolds.f.set(p.rA, q + CONTACT.rA);
        manifolds.f[q + CONTACT.lambdaN] = p.force;
      });
    });
    const counters = new Uint32Array(CNT.COUNT);
    counters[CNT.MANIFOLDS] = w.contacts.length;
    this.contacts = w.contacts.length > 0 ? { manifolds: this.upload('manifolds', manifolds.f), counters: this.upload('counters', counters) } : null;
    this.bvh = this.buildBvh();
    this.groundY = w.groundY;
  }

  /** Re-uploads the poses after `source` was edited. The old current pose becomes the previous one only if `source.previous` says so. */
  updatePoses(): void {
    this.device.queue.writeBuffer(this.posesPrev, 0, packPoses(this.source, true));
    this.device.queue.writeBuffer(this.posesCurr, 0, packPoses(this.source, false));
    this.sortTree();
  }

  /**
   * Replaces the crude tree with one that the engine's broadphase builds, over colliders as a real scene would have them: the same shapes
   * that are drawn, but, unless `cylinders` says otherwise, boxes for cylinders, a ring of capsules for a torus, and small balls for the particles of
   * surfaces, whose triangles never collide.
   */
  async buildTree(cylinders: 'box' | 'cylinder' = 'box'): Promise<void> {
    const w = this.source, { device } = this;
    const colliders: ColliderDesc[] = [];
    const put = (body: number, shape: Shape, pos: Vec3, rot: Quat): void => {
      colliders.push({ body, shape, pos, rot, frictionStatic: 0.5, frictionDynamic: 0.5, group: 1, mask: 0xffff, family: 0 });
    };
    for (const v of w.visuals) {
      const { shape } = v;
      if (shape.type === 'cylinder' && cylinders === 'box') put(v.body, { type: 'box', half: [shape.radius, shape.halfLength, shape.radius] }, v.pos, v.rot);
      else if (shape.type === 'torus') {
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * 2 * Math.PI, at: Vec3 = [Math.cos(a) * shape.radius, 0, Math.sin(a) * shape.radius];
          put(v.body, { type: 'capsule', radius: shape.tube, halfLength: shape.radius * Math.sin(Math.PI / 8) }, at, axisAngle([Math.cos(a), 0, Math.sin(a)], Math.PI / 2));
        }
      } else put(v.body, shape, v.pos, v.rot);
    }
    w.flags.forEach((f, body) => { if (f & BF.PARTICLE) put(body, { type: 'sphere', radius: 0.02 }, [0, 0, 0], IDENTITY); });
    const scene: SceneDesc = {
      bodies: w.positions.map((pos, i) => ({
        pos, rot: w.rotations[i]!, linVel: [0, 0, 0], angVel: [0, 0, 0], motion: w.flags[i]! & BF.DYNAMIC ? 'dynamic' : 'static',
        mass: 1, inertia: w.flags[i]! & BF.PARTICLE ? [0, 0, 0] : [1, 1, 1], gravityScale: 1,
      })),
      colliders, visuals: [], materials: [], joints: [], springs: [], tets: [], surfaces: [],
      camera: { target: [0, 0, 0], distance: 1, yaw: 0, pitch: 0 }, params: {}, spawnHeadroom: 0,
    };
    const caps = planCapacities(scene, device.limits.maxStorageBufferBindingSize, { pairsPerCollider: 1, manifoldsPerCollider: 0.1 });
    const buffers = new WorldBuffers(device, scene, caps, DEFAULT_PARAMS);
    this.tree = { buffers, broadphase: Broadphase.create(device, buffers) };
    await compiled(device);
    this.sortTree();
    const { u } = buffers.paramWords;
    this.bvh = { nodes: buffers.bvh, leaves: buffers.leaves, colliders: buffers.colliders, leafCount: u[PARAMS.bvhLeafCount]!, colliderCount: u[PARAMS.colliderCount]! };
  }

  private sortTree(): void {
    if (!this.tree) return;
    const { buffers, broadphase } = this.tree;
    this.device.queue.writeBuffer(buffers.poses, 0, packPoses(this.source, false));
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    broadphase.encodeTree(pass);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  /** Bounding spheres in an implicit 4-ary tree over an x-z-y sweep: crude, but it has the layout of the real one. */
  private buildBvh(): RenderWorld['bvh'] {
    const w = this.source;
    const items = w.visuals.filter((v) => v.shape.type !== 'plane').map((v) => ({ p: w.positions[v.body]!, r: v.shape.type === 'hull' ? visualDims(v.shape)[1]! : Math.hypot(...visualDims(v.shape)) * 0.8 }));
    if (items.length === 0 || items.length > 5000) return null;
    const key = (p: Vec3): number => {
      let k = 0;
      for (let bit = 9; bit >= 0; bit--) for (const c of p) k = k * 2 + ((Math.max(0, Math.min(1023, Math.floor((c + 16) * 32))) >> bit) & 1);
      return k;
    };
    items.sort((a, b) => key(a.p) - key(b.p));
    const leafCount = 4 ** Math.ceil(Math.log2(items.length) / 2);
    let level = Array.from({ length: leafCount }, (_, i) => {
      const it = items[i];
      return it ? [...it.p.map((x) => x - it.r), 0, ...it.p.map((x) => x + it.r), 0] : [1e9, 1e9, 1e9, 0, -1e9, -1e9, -1e9, 0];
    });
    const nodes: number[] = level.flat();
    while (level.length > 1) {
      level = Array.from({ length: level.length / 4 }, (_, i) => {
        const kids = level.slice(i * 4, i * 4 + 4);
        return kids[0]!.map((_v, k) => (k < 4 ? Math.min : Math.max)(...kids.map((c) => c[k]!)));
      });
      nodes.push(...level.flat());
    }
    if (nodes.length % AABB_WORDS !== 0) throw new Error('BVH node layout');
    const leaves = new Uint32Array(leafCount).fill(NONE);
    return {
      nodes: this.upload('bvh', new Float32Array(nodes)), leaves: this.upload('leaves', leaves), colliders: this.bodies,
      leafCount, colliderCount: items.length,
    };
  }

  private upload(label: string, data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>): GPUBuffer {
    const buffer = this.device.createBuffer({
      label, size: Math.max(16, data.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.device.queue.writeBuffer(buffer, 0, data);
    this.owned.push(buffer);
    return buffer;
  }

  destroy(): void {
    for (const b of this.owned) b.destroy();
    this.tree?.broadphase.destroy();
    this.tree?.buffers.destroy();
  }
}

