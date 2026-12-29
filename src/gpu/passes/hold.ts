import type { Quat, Vec3 } from '../../scene/types.ts';
import { POSE_WORDS } from '../layout.ts';

/** Readbacks in flight; further ones are skipped. */
const RING = 3;

/** Tells the processor where one body is, a few frames late: the one that is being held. */
export class HoldProbe {
  private readonly free: GPUBuffer[] = [];
  private readonly all: GPUBuffer[] = [];
  private pending: GPUBuffer | null = null;

  constructor(private readonly device: GPUDevice) {}

  encode(enc: GPUCommandEncoder, poses: GPUBuffer, body: number): void {
    const buffer = this.free.pop() ?? (this.all.length < RING ? this.add() : undefined);
    if (!buffer) return;
    enc.copyBufferToBuffer(poses, body * POSE_WORDS * 4, buffer, 0, POSE_WORDS * 4);
    this.pending = buffer;
  }

  /** Call after the submit that contains encode(). */
  async collect(): Promise<{ position: Vec3; rotation: Quat } | null> {
    const buffer = this.pending;
    this.pending = null;
    if (!buffer) return null;
    try {
      await buffer.mapAsync(GPUMapMode.READ);
    } catch {
      return null; // destroyed, or the device was lost
    }
    const [x, y, z, , qx, qy, qz, qw] = new Float32Array(buffer.getMappedRange());
    buffer.unmap();
    this.free.push(buffer);
    return { position: [x!, y!, z!], rotation: [qx!, qy!, qz!, qw!] };
  }

  destroy(): void { this.all.forEach((b) => b.destroy()); }

  private add(): GPUBuffer {
    const buffer = this.device.createBuffer({ label: 'hold', size: POSE_WORDS * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    this.all.push(buffer);
    return buffer;
  }
}
