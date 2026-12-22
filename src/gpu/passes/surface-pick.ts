import type { Vec3 } from '../../scene/types.ts';
import type { PickHit, RenderSurface } from '../../sim/types.ts';
import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, createKernel } from '../kernel.ts';
import { wgsl } from '../shader.ts';

const BEST_BYTES = 48;
const RING = 4;

interface Slot { query: GPUBuffer; best: GPUBuffer; staging: GPUBuffer; groups: GPUBindGroup[] }

/** Picks points on cloth and soft-body skins. The body it reports is the nearest corner of the triangle that was hit. */
export class SurfacePicker {
  private readonly free: Slot[] = [];
  private readonly slots: Slot[] = [];
  private readonly owned: GPUBuffer[] = [];
  private readonly sheets: { surface: RenderSurface; info: GPUBuffer }[];
  private readonly none: GPUBuffer;

  private constructor(
    private readonly device: GPUDevice, private readonly buffers: WorldBuffers, surfaces: readonly RenderSurface[],
    private readonly layout: GPUBindGroupLayout, private readonly nearest: GPUComputePipeline, private readonly winner: GPUComputePipeline,
  ) {
    this.none = this.make('surface.none', 16, GPUBufferUsage.STORAGE);
    this.sheets = surfaces.filter((s) => s.triangleCount > 0).map((surface) => {
      const info = this.make('surface.info', 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
      device.queue.writeBuffer(info, 0, new Uint32Array([surface.triangleCount, surface.tearSprings ? 1 : 0]));
      return { surface, info };
    });
  }

  static async create(device: GPUDevice, buffers: WorldBuffers, surfaces: readonly RenderSurface[]): Promise<SurfacePicker> {
    const layout = computeLayout(device, 'surface.pick', ['uniform', 'uniform', 'read', 'read', 'read', 'read', 'rw']);
    const kernel = (entryPoint: string): Promise<GPUComputePipeline> =>
      createKernel(device, { label: `surface.${entryPoint}`, code: wgsl('surface_pick'), entryPoint, layouts: [layout] });
    const [nearest, winner] = await Promise.all([kernel('nearest'), kernel('winner')]);
    return new SurfacePicker(device, buffers, surfaces, layout, nearest, winner);
  }

  /** `direction` must be a unit vector. Resolves to null on a miss, and also when too many queries are in flight. */
  async cast(origin: Vec3, direction: Vec3, maxDistance: number): Promise<PickHit | null> {
    if (this.sheets.length === 0) return null;
    const slot = this.free.pop() ?? (this.slots.length < RING ? this.addSlot() : undefined);
    if (!slot) return null;
    const { queue } = this.device;
    queue.writeBuffer(slot.query, 0, new Float32Array([...origin, maxDistance, ...direction, 0]));
    queue.writeBuffer(slot.best, 0, new Uint32Array([0xffffffff, 0]));
    const enc = this.device.createCommandEncoder({ label: 'surface.pick' });
    const pass = enc.beginComputePass({ label: 'surface.pick' });
    for (const pipeline of [this.nearest, this.winner]) {
      pass.setPipeline(pipeline);
      this.sheets.forEach(({ surface }, i) => {
        pass.setBindGroup(0, slot.groups[i]!);
        pass.dispatchWorkgroups(Math.ceil(surface.triangleCount / 64));
      });
    }
    pass.end();
    enc.copyBufferToBuffer(slot.best, 0, slot.staging, 0, BEST_BYTES);
    queue.submit([enc.finish()]);
    try {
      await slot.staging.mapAsync(GPUMapMode.READ);
    } catch {
      return null; // destroyed, or the device was lost
    }
    const bytes = slot.staging.getMappedRange().slice(0);
    slot.staging.unmap();
    this.free.push(slot);
    const f = new Float32Array(bytes), u = new Uint32Array(bytes);
    if (u[1] === 0) return null;
    const t = f[0]!;
    return {
      body: u[2]!, collider: -1, distance: t, dynamic: true,
      point: [origin[0] + t * direction[0], origin[1] + t * direction[1], origin[2] + t * direction[2]],
      normal: [f[4]!, f[5]!, f[6]!], local: [f[8]!, f[9]!, f[10]!],
    };
  }

  destroy(): void { for (const b of this.owned) b.destroy(); }

  private make(label: string, size: number, usage: number): GPUBuffer {
    const buffer = this.device.createBuffer({ label, size, usage });
    this.owned.push(buffer);
    return buffer;
  }

  private addSlot(): Slot {
    const query = this.make('surface.query', 32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const best = this.make('surface.best', BEST_BYTES, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
    const staging = this.make('surface.staging', BEST_BYTES, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
    const groups = this.sheets.map(({ surface, info }) => bind(this.device, this.layout, [
      query, info, surface.triangles, surface.tearSprings ?? this.none, this.buffers.springs, this.buffers.poses, best,
    ], 'surface.pick'));
    const slot = { query, best, staging, groups };
    this.slots.push(slot);
    return slot;
  }
}
