import type { Vec3 } from '../../scene/types.ts';
import type { FieldEvent, FieldKind } from '../../sim/types.ts';
import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { PARAMS, Words } from '../layout.ts';
import { wgsl } from '../shader.ts';

/** Fields per dispatch. A script that applies more in one tick gets several dispatches. */
const BATCH = 8;
const FIELD_WORDS = 12;
const KINDS: Record<FieldKind, number> = { blast: 0, attract: 1, vortex: 2, wind: 3 };

const unit = (v: Vec3 | undefined): Vec3 => {
  const length = v ? Math.hypot(...v) : 0;
  return v && length > 1e-9 ? [v[0] / length, v[1] / length, v[2] / length] : [0, 1, 0];
};

/** Collects field events and applies them all at the start of the next step. */
export class FieldPass {
  private readonly queue: FieldEvent[] = [];
  private readonly batches: { buffer: GPUBuffer; group: GPUBindGroup }[] = [];

  private constructor(
    private readonly device: GPUDevice, private readonly buffers: WorldBuffers,
    private readonly layout: GPUBindGroupLayout, private readonly kernel: Kernel,
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers): FieldPass {
    const layout = computeLayout(device, 'fields', ['uniform', 'read', 'read', 'read', 'rw']);
    return new FieldPass(device, buffers, layout, kernel(device, { label: 'fields', code: wgsl('fields'), layouts: [layout] }));
  }

  add(event: FieldEvent): void {
    if (!(event.radius > 0) || event.strength === 0) return;
    void this.kernel.now().catch(() => {});
    this.queue.push(event);
  }

  needs(): Kernel[] { return [this.kernel]; }

  /** Drops the events that have not been applied yet. */
  clear(): void { this.queue.length = 0; }

  /** Takes over events that have not been applied yet. */
  adopt(from: FieldPass): void { this.queue.push(...from.queue.splice(0)); }

  /** encode() in a pass of its own, if there is anything to apply. */
  encodeAll(enc: GPUCommandEncoder): void {
    if (this.queue.length === 0) return;
    const pass = enc.beginComputePass({ label: 'fields' });
    this.encode(pass);
    pass.end();
  }

  /** Records the events collected since the last call, or keeps them until the kernel is compiled. At most one call per submit. */
  encode(pass: GPUComputePassEncoder): void {
    if (!this.kernel.compiled) return;
    const bodies = this.buffers.paramWords.u[PARAMS.bodyCount]!;
    for (let batch = 0; this.queue.length > 0; batch++) {
      const words = new Words(BATCH * FIELD_WORDS); // unused entries have radius 0 and reach nothing
      this.queue.splice(0, BATCH).forEach((f, i) => {
        const at = i * FIELD_WORDS;
        words.f.set([...f.center, f.radius, ...unit(f.direction), f.strength], at);
        words.u[at + 8] = KINDS[f.kind];
      });
      const { buffer, group } = (this.batches[batch] ??= this.makeBatch());
      this.device.queue.writeBuffer(buffer, 0, words.f);
      pass.setPipeline(this.kernel.pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(bodies / 64));
    }
  }

  destroy(): void { for (const b of this.batches) b.buffer.destroy(); }

  private makeBatch(): { buffer: GPUBuffer; group: GPUBindGroup } {
    const b = this.buffers;
    const buffer = this.device.createBuffer({ label: 'fields', size: BATCH * FIELD_WORDS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    return { buffer, group: bind(this.device, this.layout, [b.params, buffer, b.poses, b.bodies, b.velocities], 'fields') };
  }
}
