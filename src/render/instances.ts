// Instanced geometry: per-frame resolve, GPU culling, and the draws that consume the result.

import { bind, computeLayout, kernel, type Kernel } from '../gpu/kernel.ts';
import { SPRING_WORDS } from '../gpu/layout.ts';
import type { RenderWorld } from '../sim/types.ts';
import { VIEWS } from './frame.ts';
import { BUCKETS, FIRST_BUCKET, buildMeshLibrary } from './geometry.ts';
import { B, COMPUTE, FRAGMENT, VERTEX, group, groupLayout, type Drawing } from './gpu.ts';
import { renderWgsl } from './modules.ts';
import type { ParticleStage } from './particles.ts';

/** Places kept behind visuals and springs for what blows chip off, see particles.ts. */
export const CHIPS = 2048;
const INST_BYTES = 64;
const VISUAL_BYTES = 64;
const DRAWS = BUCKETS * VIEWS;
const DRAW_BYTES = 32;
export const SLOT_STRIDE = 256;

const CULL_DEFINES = {
  BUCKETS, DRAWS,
  FIRST_BOX: FIRST_BUCKET.box, FIRST_SPHERE: FIRST_BUCKET.sphere, FIRST_CAPSULE: FIRST_BUCKET.capsule,
  FIRST_CYLINDER: FIRST_BUCKET.cylinder, FIRST_TORUS: FIRST_BUCKET.torus, FIRST_COIL: FIRST_BUCKET.coil, FIRST_HULL: FIRST_BUCKET.hull,
};

type Kernels = Record<'resolve' | 'springs' | 'classify' | 'args' | 'scatter', Kernel>;

interface WorldGroups { resolve: GPUBindGroup; springs: GPUBindGroup | null; cull: GPUBindGroup; draw: GPUBindGroup; hulls: GPUBindGroup | null }

/** The two pipelines a pass needs: boxes are generated in the vertex shader, everything else reads the mesh library. */
export interface InstancePipelines { box: Drawing; mesh: Drawing }

export class InstanceStage {
  /** Group 0 of every instanced render pipeline. */
  readonly drawLayout: GPUBindGroupLayout;
  /** The same for the pipelines of hulls, which read the records too. */
  readonly hullLayout: GPUBindGroupLayout;
  /** Group 1: which draw and which view, by dynamic offset. */
  readonly slotLayout: GPUBindGroupLayout;
  readonly slots: GPUBindGroup;
  /** Indirect arguments, one Draw per view and bucket. */
  readonly draws: GPUBuffer;
  private readonly counts: GPUBuffer;
  private readonly vertices: GPUBuffer;
  private readonly indices: GPUBuffer;
  private readonly meshInfo: GPUBuffer;
  private readonly slotBuffer: GPUBuffer;
  private pool: { capacity: number; insts: GPUBuffer; codes: GPUBuffer; list: GPUBuffer } | null = null;
  private bound: readonly (WorldGroups | null)[] = [];
  /** Which of the two worlds is being drawn. The buffers behind the draws serve one after the other. */
  side: 0 | 1 = 0;

  private constructor(
    private readonly device: GPUDevice, private readonly frame: GPUBuffer, private readonly palette: GPUBuffer,
    private readonly layouts: { resolve: GPUBindGroupLayout; springs: GPUBindGroupLayout; cull: GPUBindGroupLayout },
    private readonly kernels: Kernels,
  ) {
    const lib = buildMeshLibrary();
    const make = (label: string, size: number, usage: number): GPUBuffer =>
      device.createBuffer({ label, size: Math.ceil(size / 4) * 4, usage: usage | GPUBufferUsage.COPY_DST });
    this.vertices = make('mesh vertices', lib.vertices.byteLength, GPUBufferUsage.VERTEX);
    this.indices = make('mesh indices', lib.indices.byteLength, GPUBufferUsage.INDEX);
    this.meshInfo = make('mesh info', BUCKETS * 16, GPUBufferUsage.UNIFORM);
    this.slotBuffer = make('draw slots', DRAWS * SLOT_STRIDE, GPUBufferUsage.UNIFORM);
    this.counts = make('draw counts', DRAWS * 4, GPUBufferUsage.STORAGE);
    this.draws = make('draws', DRAWS * DRAW_BYTES, GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC);
    device.queue.writeBuffer(this.vertices, 0, lib.vertices);
    const indices = new Uint16Array(Math.ceil(lib.indices.length / 2) * 2);
    indices.set(lib.indices);
    device.queue.writeBuffer(this.indices, 0, indices);
    device.queue.writeBuffer(this.meshInfo, 0, new Uint32Array(lib.buckets.flatMap((b) => [b.indexCount, b.firstIndex, b.baseVertex, 0])));
    const slots = new Uint32Array((DRAWS * SLOT_STRIDE) / 4);
    for (let d = 0; d < DRAWS; d++) slots.set([d, Math.floor(d / BUCKETS)], (d * SLOT_STRIDE) / 4);
    device.queue.writeBuffer(this.slotBuffer, 0, slots);

    const both = VERTEX | FRAGMENT;
    this.drawLayout = groupLayout(device, 'instances', VERTEX, [[B.uniform, both], [B.read, both], B.read, B.read]);
    this.hullLayout = groupLayout(device, 'hull instances', VERTEX, [[B.uniform, both], [B.read, both], B.read, B.read, [B.read, both]]);
    this.slotLayout = groupLayout(device, 'draw slot', VERTEX, [B.drawSlot]);
    this.slots = group(device, this.slotLayout, [{ buffer: this.slotBuffer, size: 16 }]);
  }

  static create(device: GPUDevice, frame: GPUBuffer, palette: GPUBuffer): InstanceStage {
    const layouts = {
      resolve: computeLayout(device, 'resolve', ['uniform', 'uniform', 'read', 'read', 'read', 'read', 'read', 'read', 'rw']),
      springs: computeLayout(device, 'resolve springs', ['uniform', 'read', 'read', 'read', 'read', 'read', 'rw', 'uniform']),
      cull: groupLayout(device, 'cull', COMPUTE, [B.uniform, B.uniform, B.read, B.rw, B.rw, B.rw, B.rw]),
    };
    const cull = (entryPoint: string): Kernel =>
      kernel(device, { label: `cull ${entryPoint}`, code: renderWgsl('cull'), entryPoint, layouts: [layouts.cull], defines: CULL_DEFINES });
    return new InstanceStage(device, frame, palette, layouts, {
      resolve: kernel(device, { label: 'resolve', code: renderWgsl('resolve'), layouts: [layouts.resolve] }),
      springs: kernel(device, { label: 'resolve springs', code: renderWgsl('resolve_springs'), layouts: [layouts.springs] }),
      classify: cull('classify'), args: cull('args'), scatter: cull('scatter'),
    });
  }

  needs(): Kernel[] {
    const { springs: _, ...always } = this.kernels;
    return Object.values(always);
  }

  springNeeds(): Kernel[] { return [this.kernels.springs]; }

  private get groups(): WorldGroups | null { return this.bound[this.side] ?? null; }

  setWorld(...worlds: readonly (RenderWorld | null)[]): void {
    const { device } = this;
    const capacity = Math.max(1, ...worlds.map((world) => (world ? Math.floor(world.visuals.size / VISUAL_BYTES) + (world.springs ? Math.floor(world.springs.size / (SPRING_WORDS * 4)) : 0) + CHIPS : 0)));
    if (worlds.some((world) => world) && this.pool?.capacity !== capacity) {
      this.releasePool();
      const make = (label: string, size: number): GPUBuffer =>
        device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      this.pool = {
        capacity,
        insts: make('instances', capacity * INST_BYTES),
        codes: make('cull codes', capacity * 4),
        list: make('visible instances', capacity * VIEWS * 4),
      };
    }
    this.bound = worlds.map((world) => world && this.bindWorld(world));
  }

  private bindWorld(world: RenderWorld): WorldGroups {
    const { device, frame, layouts } = this, { insts, codes, list } = this.pool!;
    return {
      resolve: bind(device, layouts.resolve, [frame, this.palette, world.visuals, world.materials, world.posesPrev, world.posesCurr, world.bodies, world.bodyInfo, insts]),
      springs: world.springs ? bind(device, layouts.springs, [frame, world.springs, world.materials, world.posesPrev, world.posesCurr, world.bodies, insts, this.palette]) : null,
      cull: bind(device, layouts.cull, [frame, this.meshInfo, insts, codes, this.counts, this.draws, list]),
      draw: bind(device, this.drawLayout, [frame, insts, list, this.draws]),
      hulls: world.hulls ? bind(device, this.hullLayout, [frame, insts, list, this.draws, world.hulls]) : null,
    };
  }

  /** `particles` are given while there may be chips, and then have CHIPS places after the springs. */
  encodeCulling(enc: GPUCommandEncoder, visualCount: number, springCount: number, particles: ParticleStage | null, timestampWrites?: GPUComputePassTimestampWrites): void {
    enc.clearBuffer(this.counts);
    const pass = enc.beginComputePass({ label: 'cull', timestampWrites });
    if (this.groups) {
      const total = visualCount + springCount + (particles ? CHIPS : 0);
      const run = (kernel: Kernel, bindGroup: GPUBindGroup, items: number): void => {
        // Without springs, theirs may not even be compiled.
        if (items <= 0) return;
        pass.setPipeline(kernel.pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(Math.ceil(items / 64));
      };
      run(this.kernels.resolve, this.groups.resolve, visualCount);
      if (this.groups.springs) run(this.kernels.springs, this.groups.springs, springCount);
      particles?.encodeChips(pass, this.pool!.insts);
      run(this.kernels.classify, this.groups.cull, total);
      run(this.kernels.args, this.groups.cull, 1);
      run(this.kernels.scatter, this.groups.cull, total);
    }
    pass.end();
  }

  /** `hull`: the pipeline for them, once it is there and there are any. */
  draw(pass: GPURenderPassEncoder, view: number, pipelines: InstancePipelines, hull: Drawing | null): void {
    if (!this.groups) return;
    pass.setBindGroup(0, this.groups.draw);
    pass.setVertexBuffer(0, this.vertices);
    pass.setIndexBuffer(this.indices, 'uint16');
    for (let bucket = 0; bucket < FIRST_BUCKET.hull; bucket++) {
      if (bucket === 0) pass.setPipeline(pipelines.box.pipeline);
      if (bucket === 1) pass.setPipeline(pipelines.mesh.pipeline);
      const slot = view * BUCKETS + bucket;
      pass.setBindGroup(1, this.slots, [slot * SLOT_STRIDE]);
      pass.drawIndexedIndirect(this.draws, slot * DRAW_BYTES);
    }
    if (!hull || !this.groups.hulls) return;
    pass.setPipeline(hull.pipeline);
    pass.setBindGroup(0, this.groups.hulls);
    for (let bucket = FIRST_BUCKET.hull; bucket < BUCKETS; bucket++) {
      const slot = view * BUCKETS + bucket;
      pass.setBindGroup(1, this.slots, [slot * SLOT_STRIDE]);
      // The four words that matter lie in the same places, and the base vertex, here the first instance, is 0.
      pass.drawIndirect(this.draws, slot * DRAW_BYTES);
    }
  }

  /** Every instance of the frame, as encodeCulling() resolves it: visuals first, springs right after them, then chips. */
  get insts(): GPUBuffer | null { return this.pool?.insts ?? null; }

  /** For tests: the buffers behind the draws. */
  get debug(): { insts: GPUBuffer; list: GPUBuffer; draws: GPUBuffer } | null {
    return this.pool && { insts: this.pool.insts, list: this.pool.list, draws: this.draws };
  }

  private releasePool(): void {
    this.pool?.insts.destroy(); this.pool?.codes.destroy(); this.pool?.list.destroy();
    this.pool = null;
  }

  destroy(): void {
    this.releasePool();
    for (const b of [this.vertices, this.indices, this.meshInfo, this.slotBuffer, this.counts, this.draws]) b.destroy();
  }
}
