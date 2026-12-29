// GPU time of a whole picture or tick, from the start of its first pass to the end of its last.

const RING = 3;

export class SpanTimer {
  private readonly queries: GPUQuerySet;
  private readonly resolved: GPUBuffer;
  private readonly staging: { buffer: GPUBuffer; busy: boolean }[];
  private active: { buffer: GPUBuffer; busy: boolean } | null = null;
  /** Milliseconds of the latest measurement, null until the first one arrives. */
  latest: number | null = null;
  /** The same, smoothed. */
  milliseconds: number | null = null;

  constructor(device: GPUDevice, label: string) {
    this.queries = device.createQuerySet({ label, type: 'timestamp', count: 2 });
    this.resolved = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    this.staging = Array.from({ length: RING }, () => ({
      buffer: device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), busy: false,
    }));
  }

  /** Both ends in a single pass. */
  whole(): GPUComputePassTimestampWrites | undefined { return this.begin() && { querySet: this.queries, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 }; }

  /** Skips measuring this time when all readbacks are still in flight. */
  begin(): GPUComputePassTimestampWrites | undefined {
    this.active = this.staging.find((s) => !s.busy) ?? null;
    return this.active ? { querySet: this.queries, beginningOfPassWriteIndex: 0 } : undefined;
  }

  end(): GPUComputePassTimestampWrites & GPURenderPassTimestampWrites | undefined {
    return this.active ? { querySet: this.queries, endOfPassWriteIndex: 1 } : undefined;
  }

  resolve(enc: GPUCommandEncoder): void {
    if (!this.active) return;
    enc.resolveQuerySet(this.queries, 0, 2, this.resolved, 0);
    enc.copyBufferToBuffer(this.resolved, 0, this.active.buffer, 0, 16);
  }

  /** Call after submitting the encoder given to resolve(). */
  collect(): void {
    const slot = this.active;
    if (!slot) return;
    slot.busy = true;
    slot.buffer.mapAsync(GPUMapMode.READ).then(() => {
      const [t0, t1] = new BigUint64Array(slot.buffer.getMappedRange()) as unknown as [bigint, bigint];
      const ms = Number(t1 - t0) / 1e6;
      slot.buffer.unmap();
      slot.busy = false;
      if (!(ms > 0 && ms < 1e5)) return;
      this.latest = ms;
      this.milliseconds = this.milliseconds === null ? ms : this.milliseconds * 0.9 + ms * 0.1;
    }, () => { /* The device was lost or the timer destroyed; there is nothing left to measure. */ });
  }

  destroy(): void {
    this.queries.destroy();
    this.resolved.destroy();
    for (const s of this.staging) s.buffer.destroy();
  }
}
