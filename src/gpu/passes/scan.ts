import { bind, computeLayout, createKernel } from '../kernel.ts';
import { wgsl } from '../shader.ts';

/** Elements handled by one workgroup. Two levels cover a million elements, three cover a billion. */
const BLOCK = 1024;
/** Bytes between the per-level uniforms: the guaranteed minUniformBufferOffsetAlignment. */
const SLOT = 256;

export interface ScanTarget {
  /** Holds the counts and receives the sums. Needs STORAGE usage. */
  buffer: GPUBuffer;
  /** First word of the range inside `buffer`. Any alignment. Default 0. */
  offset?: number;
  /** Largest element count this job will ever see. */
  capacity: number;
  /** Take the element count from word `word` of this buffer on the GPU timeline instead of from encode(). Clamped to `capacity`. */
  countFrom?: { buffer: GPUBuffer; word: number };
}

interface Kernels {
  reduce: GPUComputePipeline;
  down: GPUComputePipeline;
  args: GPUComputePipeline;
  reduceLayout: GPUBindGroupLayout;
  downLayout: GPUBindGroupLayout;
  argsLayout: GPUBindGroupLayout;
}

/**
 * In-place exclusive prefix sum over u32 (wrapping addition). out[i] = in[0] + ... + in[i - 1].
 *
 * For CSR offsets, scan N + 1 words whose last word is zero: it then receives the total.
 *
 * Reduce, scan, propagate with 1024 elements per workgroup: 1 dispatch up to 1024 elements, 3 up to about a million, 5 beyond.
 *
 *     const scan = await Scan.create(device);
 *     const job = scan.job({ buffer, offset, capacity: n + 1 });   // once
 *     job.encode(pass, n + 1);                                      // every step
 */
export class Scan {
  private constructor(private readonly device: GPUDevice, private readonly kernels: Kernels) {}

  static async create(device: GPUDevice): Promise<Scan> {
    const reduceLayout = computeLayout(device, 'scan.reduce', ['uniform', 'read', 'rw']);
    const downLayout = computeLayout(device, 'scan.down', ['uniform', 'rw', 'read']);
    const argsLayout = computeLayout(device, 'scan.args', ['uniform', 'read', 'rw', 'rw']);
    const [reduce, down, args] = await Promise.all([
      createKernel(device, { label: 'scan.reduce', code: wgsl('scan_reduce'), layouts: [reduceLayout] }),
      createKernel(device, { label: 'scan.down', code: wgsl('scan_down'), layouts: [downLayout] }),
      createKernel(device, { label: 'scan.args', code: wgsl('scan_args'), layouts: [argsLayout] }),
    ]);
    return new Scan(device, { reduce, down, args, reduceLayout, downLayout, argsLayout });
  }

  /** Allocates the scratch space for one range. Keep the job and encode it as often as needed. */
  job(target: ScanTarget): ScanJob {
    return new ScanJob(this.device, this.kernels, target);
  }
}

export class ScanJob {
  /** Range { offset, count } per level. */
  private readonly ranges: GPUBuffer;
  /** Block totals: element k is the sum of block k one level below. */
  private readonly totals: GPUBuffer[] = [];
  /** The coarsest level has one block and nothing before it. */
  private readonly zero: GPUBuffer;
  private readonly reduceGroups: GPUBindGroup[] = [];
  private readonly downGroups: GPUBindGroup[] = [];
  private readonly indirect: { args: GPUBuffer; config: GPUBuffer; group: GPUBindGroup } | null = null;
  private readonly capacity: number;
  private readonly levels: number;
  private uploadedCount = -1;

  constructor(private readonly device: GPUDevice, private readonly kernels: Kernels, private readonly target: ScanTarget) {
    this.capacity = Math.max(1, target.capacity);
    const S = GPUBufferUsage.STORAGE;
    const sizes = levelSizes(this.capacity);
    this.levels = sizes.length;
    this.ranges = device.createBuffer({
      label: 'scan.ranges', size: SLOT * this.levels, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST | S,
    });
    this.zero = device.createBuffer({ label: 'scan.zero', size: 16, usage: S });
    for (const size of sizes.slice(1)) {
      this.totals.push(device.createBuffer({ label: 'scan.totals', size: Math.max(16, size * 4), usage: S }));
    }
    for (let level = 0; level < this.levels; level++) {
      const range = { buffer: this.ranges, offset: SLOT * level, size: 16 };
      const data = level === 0 ? target.buffer : this.totals[level - 1]!;
      const above = this.totals[level];
      this.downGroups.push(bind(device, kernels.downLayout, [range, data, above ?? this.zero], 'scan.down'));
      if (above) this.reduceGroups.push(bind(device, kernels.reduceLayout, [range, data, above], 'scan.reduce'));
    }
    if (target.countFrom) {
      const args = device.createBuffer({ label: 'scan.args', size: 16 * this.levels, usage: S | GPUBufferUsage.INDIRECT });
      const config = device.createBuffer({ label: 'scan.config', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(config, 0, new Uint32Array([target.offset ?? 0, this.capacity, target.countFrom.word, this.levels]));
      this.indirect = { args, config, group: bind(device, kernels.argsLayout, [config, target.countFrom.buffer, this.ranges, args], 'scan.args') };
    }
  }

  /**
   * Records the scan. `count` defaults to the capacity and is ignored when the job was created with `countFrom`.
   *
   * The count travels through queue.writeBuffer, which takes effect before the next submit: one job may be encoded many times per
   * submit, but always with the same count. Use two jobs for two different counts.
   */
  encode(pass: GPUComputePassEncoder, count = this.capacity): void {
    if (this.indirect) {
      pass.setPipeline(this.kernels.args);
      pass.setBindGroup(0, this.indirect.group);
      pass.dispatchWorkgroups(1);
      this.sweep(pass, this.levels);
      return;
    }
    if (count > this.capacity) throw new RangeError(`scan of ${count} elements exceeds the job's capacity of ${this.capacity}`);
    if (count <= 0) return;
    const sizes = levelSizes(count);
    if (count !== this.uploadedCount) {
      const words = new Uint32Array((SLOT / 4) * this.levels);
      sizes.forEach((size, level) => { words.set([level === 0 ? this.target.offset ?? 0 : 0, size], (SLOT / 4) * level); });
      this.device.queue.writeBuffer(this.ranges, 0, words);
      this.uploadedCount = count;
    }
    this.sweep(pass, sizes.length, sizes);
  }

  /**
   * When fewer levels are needed than the job owns, the coarsest one still reads the totals above it, but only element 0,
   * and that is zero both in a fresh buffer and after any earlier exclusive scan.
   */
  private sweep(pass: GPUComputePassEncoder, levels: number, sizes?: readonly number[]): void {
    const dispatch = (level: number): void => {
      if (sizes) pass.dispatchWorkgroups(Math.ceil(sizes[level]! / BLOCK));
      else pass.dispatchWorkgroupsIndirect(this.indirect!.args, 16 * level);
    };
    pass.setPipeline(this.kernels.reduce);
    for (let level = 0; level < levels - 1; level++) {
      pass.setBindGroup(0, this.reduceGroups[level]!);
      dispatch(level);
    }
    pass.setPipeline(this.kernels.down);
    for (let level = levels - 1; level >= 0; level--) {
      pass.setBindGroup(0, this.downGroups[level]!);
      dispatch(level);
    }
  }

  destroy(): void {
    this.ranges.destroy();
    this.zero.destroy();
    this.totals.forEach((b) => b.destroy());
    this.indirect?.args.destroy();
    this.indirect?.config.destroy();
  }
}

/** Element count per level, finest first; the last level fits in one block. */
function levelSizes(count: number): number[] {
  const sizes = [count];
  while (sizes.at(-1)! > BLOCK) sizes.push(Math.ceil(sizes.at(-1)! / BLOCK));
  return sizes;
}
