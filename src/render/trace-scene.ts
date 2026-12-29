// The scene as rays see it: a record per drawn thing, and two trees over them.
//
//   main tree     the leaves of the physics BVH in the order the broadphase sorted them, each pointing at the visual of its collider
//   extra tree    whatever is drawn but does not collide in the same shape: decorations, springs, cloth, soft-body skins
//
// Only the order of the leaves is taken from the physics. The boxes are refitted here, to the interpolated poses of this very frame,
// by the kernel that also builds the physics tree. So the boxes are tight, always contain what is drawn, and nothing depends
// on when the simulation last touched its own tree. The refit costs one or two dispatches per four levels; the expensive part
// of a BVH, the sort, comes for free.

import { bvhNodeCount, nextPow2, nextPow4 } from '../gpu/buffers.ts';
import { compileNow } from '../gpu/compile.ts';
import { bind, computeLayout, createKernel, kernel as pendingKernel, type Kernel } from '../gpu/kernel.ts';
import { AABB_WORDS, PARAMS, PARAMS_WORDS, SPRING_WORDS } from '../gpu/layout.ts';
import { RadixSort, type SortJob } from '../gpu/passes/sort.ts';
import { wgsl } from '../gpu/shader.ts';
import type { RenderWorld } from '../sim/types.ts';
import { renderWgsl } from './modules.ts';
import type { Skin } from './surfaces.ts';
import type { TraceStruct } from './trace-frame.ts';

const DRAWN_BYTES = 48;
const VISUAL_BYTES = 64;
const NODE_BYTES = AABB_WORDS * 4;
/** Leaves per workgroup of bvh_build.wgsl, which emits the four levels above them. */
const BUILD_GROUP = 256;
const LEVEL_SLOT = 256;
const MAX_BUILD_STEPS = 5;
/** Frames between two sorts of the extra tree while nothing calls for one. */
const SORT_INTERVAL = 40;

type Kernels = Awaited<ReturnType<typeof createKernels>>;

async function createKernels(device: GPUDevice) {
  const layouts = {
    place: computeLayout(device, 'trace place', ['uniform', 'uniform', 'read', 'rw', 'rw', 'read', 'read']),
    placeSurface: computeLayout(device, 'trace place surface', ['uniform', 'uniform', 'read', 'rw', 'rw', 'read', 'read']),
    sheet: computeLayout(device, 'trace sheet', ['uniform', 'read']),
    tornSheet: computeLayout(device, 'trace torn sheet', ['uniform', 'read', 'read']),
    match: computeLayout(device, 'trace match', ['uniform', 'uniform', 'read', 'read', 'read', 'rw', 'rw', 'rw', 'rw']),
    extras: computeLayout(device, 'trace extras', ['uniform', 'uniform', 'read', 'read', 'read', 'rw', 'rw', 'rw']),
    build: computeLayout(device, 'trace build', ['uniform', 'uniform', 'rw', 'read', 'rw']),
  };
  const kernel = (code: string, label: string, entryPoint: string, ...groups: GPUBindGroupLayout[]): Promise<GPUComputePipeline> =>
    createKernel(device, { label: `${label} ${entryPoint}`, code, entryPoint, layouts: groups });
  const [place, clear, placeSurface, insert, find, fixed, loose, fromLeaves, fromNodes] = await Promise.all([
    kernel(renderWgsl('trace_place'), 'trace place', 'main', layouts.place),
    kernel(renderWgsl('trace_place'), 'trace place', 'clear', layouts.place),
    kernel(renderWgsl('trace_place_surface'), 'trace place surface', 'main', layouts.placeSurface, layouts.sheet),
    kernel(renderWgsl('trace_match'), 'trace match', 'insert', layouts.match),
    kernel(renderWgsl('trace_match'), 'trace match', 'find', layouts.match),
    kernel(renderWgsl('trace_extras'), 'trace extras', 'fixed', layouts.extras),
    kernel(renderWgsl('trace_extras'), 'trace extras', 'loose', layouts.extras),
    kernel(wgsl('bvh_build'), 'trace build', 'fromLeaves', layouts.build),
    kernel(wgsl('bvh_build'), 'trace build', 'fromNodes', layouts.build),
  ]);
  const sorter = RadixSort.create(device);
  await compileNow(sorter.needs());
  return { layouts, place, clear, placeSurface, insert, find, fixed, loose, fromLeaves, fromNodes, sorter };
}

/** An implicit 4-ary tree over a list of record indices. */
class Tree {
  readonly nodes: GPUBuffer;
  /** Record index per leaf. */
  readonly order: GPUBuffer;
  leaves = 1;
  private readonly params: GPUBuffer;
  private readonly levels: GPUBuffer;
  private readonly groups: GPUBindGroup[] = [];
  private items = -1;

  constructor(private readonly device: GPUDevice, private readonly kernels: Kernels, label: string, capacity: number, boxes: GPUBuffer) {
    const leaves = nextPow4(capacity);
    const { STORAGE, UNIFORM, COPY_DST, COPY_SRC } = GPUBufferUsage;
    this.nodes = device.createBuffer({ label: `${label} nodes`, size: bvhNodeCount(leaves) * NODE_BYTES, usage: STORAGE | COPY_SRC });
    this.order = device.createBuffer({ label: `${label} order`, size: Math.max(4, leaves) * 4, usage: STORAGE | COPY_SRC });
    this.params = device.createBuffer({ label: `${label} params`, size: PARAMS_WORDS * 4, usage: UNIFORM | COPY_DST });
    this.levels = device.createBuffer({ label: `${label} levels`, size: LEVEL_SLOT * MAX_BUILD_STEPS, usage: UNIFORM | COPY_DST });
    const words = new Uint32Array((LEVEL_SLOT / 4) * MAX_BUILD_STEPS);
    for (let s = 0; s < MAX_BUILD_STEPS; s++) words[(LEVEL_SLOT / 4) * s] = 4 * s;
    device.queue.writeBuffer(this.levels, 0, words);
    for (let s = 0; s < MAX_BUILD_STEPS; s++) {
      this.groups.push(bind(device, kernels.layouts.build, [this.params, { buffer: this.levels, offset: LEVEL_SLOT * s, size: 16 }, this.nodes, boxes, this.order], label));
    }
  }

  /** Index of the root node. */
  get root(): number { return bvhNodeCount(this.leaves) - 1; }

  /** Call before encode() when the number of items changed. */
  resize(items: number): void {
    if (items === this.items) return;
    this.items = items;
    this.leaves = nextPow4(items);
    const words = new Uint32Array(PARAMS_WORDS);
    words[PARAMS.colliderCount] = items;
    words[PARAMS.bvhLeafCount] = this.leaves;
    this.device.queue.writeBuffer(this.params, 0, words);
  }

  encode(pass: GPUComputePassEncoder): void {
    let size = this.leaves;
    for (let step = 0; step === 0 || size > 1; step++) {
      size = Math.ceil(size / BUILD_GROUP);
      pass.setPipeline(step === 0 ? this.kernels.fromLeaves : this.kernels.fromNodes);
      pass.setBindGroup(0, this.groups[step]!);
      pass.dispatchWorkgroups(size);
    }
  }

  destroy(): void { for (const b of [this.nodes, this.order, this.params, this.levels]) b.destroy(); }
}

interface Bound {
  /** This frame's records and the previous frame's, swapping roles. */
  drawn: [GPUBuffer, GPUBuffer];
  main: Tree;
  extra: Tree;
  heads: GPUBuffer;
  bounds: GPUBuffer;
  looseCount: GPUBuffer;
  sort: SortJob;
  /** Indexed by which of `drawn` is current. */
  place: GPUBindGroup[];
  placeSurface: GPUBindGroup[];
  sheets: { group: GPUBindGroup; triangles: number; torn: { group: GPUBindGroup; list: GPUBuffer } | null }[];
  match: GPUBindGroup;
  extras: GPUBindGroup;
  springBase: number;
  triangleBase: number;
  triangles: number;
  empty: number;
  hashMask: number;
  owned: GPUBuffer[];
}

interface Staging { buffer: GPUBuffer; busy: boolean; visuals: number }

export class TraceScene {
  private bound: Bound | null = null;
  private current: 0 | 1 = 0;
  private counts = { visuals: 0, springs: 0, colliders: 0 };
  /** Visuals outside the main tree, as last read back; null until the first answer for this world. */
  private loose: { count: number; visuals: number } | null = null;
  private extraItems = -1;
  private sortedVisuals = -1;
  private age = 0;
  private sortNow = false;
  private readonly staging: Staging[] = [];
  private pending: Staging | null = null;
  private tornKernel: Kernel | null = null;

  private constructor(
    private readonly device: GPUDevice, private readonly frame: GPUBuffer, private readonly trace: GPUBuffer, private readonly kernels: Kernels,
  ) {}

  static async create(device: GPUDevice, frame: GPUBuffer, trace: GPUBuffer): Promise<TraceScene> {
    return new TraceScene(device, frame, trace, await createKernels(device));
  }

  /** Buffers for tracing; `drawn` and `last` swap from frame to frame, so there are two sets. */
  get buffers(): { drawn: GPUBuffer; last: GPUBuffer; nodes: GPUBuffer; extraNodes: GPUBuffer }[] {
    const b = this.bound!;
    return [0, 1].map((i) => ({ drawn: b.drawn[i]!, last: b.drawn[1 - i]!, nodes: b.main.nodes, extraNodes: b.extra.nodes }));
  }
  /** Which set belongs to the frame being recorded. */
  get parity(): 0 | 1 { return this.current; }

  /**
   * `insts` are this frame's instances as InstanceStage resolves them, `skin` the triangles SurfaceStage prepares,
   * `hulls` the records of hulls or a stand-in.
   */
  setWorld(world: RenderWorld | null, insts: GPUBuffer | null, skin: Skin | null, hulls: GPUBuffer): void {
    this.release();
    if (!world?.bvh || !insts) return;
    const { device, frame, trace, kernels } = this, { layouts } = kernels, { bvh } = world;
    const owned: GPUBuffer[] = [];
    const make = (label: string, size: number, usage = 0): GPUBuffer => {
      const buffer = device.createBuffer({ label, size: Math.max(16, size), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | usage });
      owned.push(buffer);
      return buffer;
    };
    const visuals = Math.max(1, Math.floor(world.visuals.size / VISUAL_BYTES));
    const springs = world.springs ? Math.floor(world.springs.size / (SPRING_WORDS * 4)) : 0;
    const triangles = skin ? skin.sheets.reduce((n, s) => n + s.triangleCount, 0) : 0;
    const springBase = visuals, triangleBase = visuals + springs, empty = triangleBase + triangles;
    const boxes = make('trace boxes', (empty + 1) * NODE_BYTES);
    const drawn: [GPUBuffer, GPUBuffer] = [make('drawn a', (empty + 1) * DRAWN_BYTES), make('drawn b', (empty + 1) * DRAWN_BYTES)];
    const main = new Tree(device, kernels, 'trace main', Math.floor(bvh.leaves.size / 4), boxes);
    const extra = new Tree(device, kernels, 'trace extra', Math.max(1, empty), boxes);
    const hash = nextPow2(visuals);
    const heads = make('trace heads', hash * 4), chain = make('trace chain', visuals * 4), claimed = make('trace claimed', visuals * 4);
    const keys = make('trace keys', empty * 4), keysAlt = make('trace keys alt', empty * 4), orderAlt = make('trace order alt', empty * 4);
    const bounds = make('trace bounds', NODE_BYTES), looseCount = make('trace loose', 16);
    this.bound = {
      drawn, main, extra, heads, bounds, looseCount, springBase, triangleBase, triangles, empty, hashMask: hash - 1, owned,
      sort: kernels.sorter.job({ keys, values: extra.order, keysAlt, valuesAlt: orderAlt }, empty),
      place: [0, 1].map((i) => bind(device, layouts.place, [frame, trace, drawn[1 - i]!, drawn[i]!, boxes, insts, hulls])),
      placeSurface: skin ? [0, 1].map((i) => bind(device, layouts.placeSurface, [frame, trace, drawn[1 - i]!, drawn[i]!, boxes, skin.positions, skin.normals])) : [],
      sheets: (skin?.sheets ?? []).map((s) => {
        const info = device.createBuffer({ label: 'trace sheet', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        owned.push(info);
        // KIND_SHEET and KIND_FACET of trace_drawn.wgsl.
        device.queue.writeBuffer(info, 0, new Uint32Array([s.firstTriangle, s.triangleCount, s.doubleSided ? 8 : 9, 0]));
        const torn = s.torn && { group: bind(device, layouts.tornSheet, [info, s.triangles, s.torn]), list: s.torn };
        return { group: bind(device, layouts.sheet, [info, s.alive]), triangles: s.triangleCount, torn };
      }),
      match: bind(device, layouts.match, [frame, trace, world.visuals, bvh.colliders, bvh.leaves, heads, chain, main.order, claimed]),
      extras: bind(device, layouts.extras, [frame, trace, boxes, claimed, bounds, extra.order, keys, looseCount]),
    };
  }

  /** Writes the records of torn triangles. Compiled for the first world with cloth. */
  get placePieces(): Kernel {
    const { device, kernels: { layouts } } = this;
    return (this.tornKernel ??= pendingKernel(device, { label: 'trace place pieces', code: renderWgsl('trace_place_pieces'), layouts: [layouts.placeSurface, layouts.tornSheet] }));
  }

  /** Settles the counts of the frame about to be recorded and writes them into the uniform block. */
  prepare(world: RenderWorld, out: TraceStruct): void {
    const b = this.bound!;
    this.current = this.current === 0 ? 1 : 0;
    const visuals = Math.min(world.visualCount, b.springBase), springs = world.springs ? Math.min(world.springCount, b.triangleBase - b.springBase) : 0;
    const colliders = Math.min(world.bvh!.colliderCount, Math.floor(world.bvh!.leaves.size / 4));
    // Until the GPU has said how many visuals the main tree leaves out, make room for all of them.
    const loose = this.loose ? Math.min(visuals, this.loose.count + Math.max(0, visuals - this.loose.visuals)) : visuals;
    const fixed = springs + b.triangles, items = fixed + loose;
    this.sortNow = items !== this.extraItems || visuals !== this.sortedVisuals || springs !== this.counts.springs || ++this.age >= SORT_INTERVAL;
    if (this.sortNow) { this.extraItems = items; this.sortedVisuals = visuals; this.age = 0; }
    this.counts = { visuals, springs, colliders };
    b.main.resize(colliders);
    b.extra.resize(items);
    out.setU('springBase', [b.springBase, b.triangleBase, b.empty, colliders, b.main.leaves, b.main.root, fixed, items, b.extra.leaves, b.extra.root, b.hashMask]);
  }

  /** Call after the instances were resolved and the surfaces skinned. */
  encode(enc: GPUCommandEncoder): void {
    const b = this.bound!, k = this.kernels, { visuals, springs, colliders } = this.counts;
    enc.clearBuffer(b.heads);
    if (this.sortNow) enc.clearBuffer(b.looseCount);
    const pass = enc.beginComputePass({ label: 'trace scene' });
    const run = (kernel: GPUComputePipeline, group: GPUBindGroup, items: number): void => {
      if (items <= 0) return;
      pass.setPipeline(kernel);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(items / 64));
    };
    run(k.clear, b.place[this.current]!, 1);
    run(k.place, b.place[this.current]!, visuals + springs);
    for (const s of b.sheets) {
      pass.setBindGroup(1, s.group);
      run(k.placeSurface, b.placeSurface[this.current]!, s.triangles);
    }
    if (this.tornKernel?.compiled) {
      pass.setPipeline(this.tornKernel.pipeline);
      for (const { torn } of b.sheets) {
        if (!torn) continue;
        pass.setBindGroup(0, b.placeSurface[this.current]!);
        pass.setBindGroup(1, torn.group);
        // The third dispatch in the header of the list, see surfaces.ts.
        pass.dispatchWorkgroupsIndirect(torn.list, 32);
      }
    }
    run(k.insert, b.match, visuals);
    run(k.find, b.match, colliders);
    b.main.encode(pass);
    if (this.sortNow) {
      run(k.fixed, b.extras, this.extraItems);
      run(k.loose, b.extras, visuals);
      b.sort.encode(pass, this.extraItems);
    }
    b.extra.encode(pass);
    pass.end();
    enc.copyBufferToBuffer(b.extra.nodes, b.extra.root * NODE_BYTES, b.bounds, 0, NODE_BYTES);
    if (this.sortNow) this.measure(enc, b.looseCount, visuals);
  }

  /** Call after the encoder given to encode() was submitted. */
  collect(): void {
    const slot = this.pending;
    this.pending = null;
    if (!slot) return;
    const world = this.bound;
    slot.buffer.mapAsync(GPUMapMode.READ).then(() => {
      const count = new Uint32Array(slot.buffer.getMappedRange())[0]!;
      slot.buffer.unmap();
      slot.busy = false;
      if (this.bound === world) this.loose = { count, visuals: slot.visuals };
    }, () => { /* The device was lost or the renderer destroyed. */ });
  }

  /** For tests: how many items each tree holds. */
  get debug(): { mainItems: number; extraItems: number; loose: number | null; order: GPUBuffer; empty: number } {
    return { mainItems: this.counts.colliders, extraItems: this.extraItems, loose: this.loose?.count ?? null, order: this.bound!.main.order, empty: this.bound!.empty };
  }

  private measure(enc: GPUCommandEncoder, source: GPUBuffer, visuals: number): void {
    let slot = this.staging.find((s) => !s.busy);
    if (!slot) {
      if (this.staging.length >= 4) return;
      slot = { buffer: this.device.createBuffer({ label: 'trace loose readback', size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), busy: false, visuals: 0 };
      this.staging.push(slot);
    }
    slot.busy = true;
    slot.visuals = visuals;
    enc.copyBufferToBuffer(source, 0, slot.buffer, 0, 16);
    this.pending = slot;
  }

  /** Frees everything that belongs to the world. */
  release(): void {
    const b = this.bound;
    if (b) {
      b.main.destroy(); b.extra.destroy(); b.sort.destroy();
      for (const buffer of b.owned) buffer.destroy();
    }
    this.bound = null;
    this.loose = null;
    this.extraItems = -1;
    this.sortedVisuals = -1;
  }

  destroy(): void {
    this.release();
    for (const s of this.staging) s.buffer.destroy();
  }
}
