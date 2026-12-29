import type { GpuPhase } from '../../sim/types.ts';

/** The guaranteed size of a query set. */
const QUERIES = 4096;

/**
 * GPU time per solver phase. Timestamps are only allowed at the edges of a compute pass, so a measured tick is split into many short
 * passes. That costs a little, which is why the engine measures only now and then.
 */
export class PhaseTimer {
  private readonly set: GPUQuerySet;
  private readonly resolved: GPUBuffer;
  private readonly staging: GPUBuffer;
  private phases: GpuPhase[] = [];
  private busy = false;

  constructor(device: GPUDevice) {
    this.set = device.createQuerySet({ label: 'phases', type: 'timestamp', count: QUERIES });
    this.resolved = device.createBuffer({ label: 'phases.resolved', size: QUERIES * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    this.staging = device.createBuffer({ label: 'phases.staging', size: QUERIES * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  }

  /** False while the previous measurement is still on its way back. */
  get ready(): boolean { return !this.busy; }

  /** A compute pass whose duration counts towards `phase`. */
  pass(enc: GPUCommandEncoder, phase: GpuPhase): GPUComputePassEncoder {
    const first = this.phases.length * 2;
    // More passes than queries needs thousands of iterations per tick; the rest then goes unmeasured.
    if (first + 1 >= QUERIES) return enc.beginComputePass({ label: phase });
    this.phases.push(phase);
    return enc.beginComputePass({ label: phase, timestampWrites: { querySet: this.set, beginningOfPassWriteIndex: first, endOfPassWriteIndex: first + 1 } });
  }

  /** Call once, after the last timed pass of the submit. */
  resolve(enc: GPUCommandEncoder): void {
    const count = this.phases.length * 2;
    if (count === 0) return;
    enc.resolveQuerySet(this.set, 0, count, this.resolved, 0);
    enc.copyBufferToBuffer(this.resolved, 0, this.staging, 0, count * 8);
  }

  /** Milliseconds per phase. Call after the submit. */
  async collect(): Promise<Partial<Record<GpuPhase, number>> | null> {
    const phases = this.phases;
    this.phases = [];
    if (phases.length === 0) return null;
    this.busy = true;
    try {
      await this.staging.mapAsync(GPUMapMode.READ, 0, phases.length * 16);
    } catch {
      return null; // destroyed, or the device was lost
    }
    const stamps = new BigUint64Array(this.staging.getMappedRange(0, phases.length * 16));
    const out: Partial<Record<GpuPhase, number>> = {};
    phases.forEach((phase, i) => {
      // Browsers round timestamps, and some drivers reset the clock: never report negative time.
      const ns = stamps[2 * i + 1]! > stamps[2 * i]! ? Number(stamps[2 * i + 1]! - stamps[2 * i]!) : 0;
      out[phase] = (out[phase] ?? 0) + ns * 1e-6;
    });
    this.staging.unmap();
    this.busy = false;
    return out;
  }

  destroy(): void {
    this.set.destroy();
    this.resolved.destroy();
    this.staging.destroy();
  }
}
