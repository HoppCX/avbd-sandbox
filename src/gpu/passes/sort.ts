import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { wgsl } from '../shader.ts';
import { Scan, type ScanJob } from './scan.ts';

/** Elements sorted by one workgroup in local memory. */
const BLOCK = 1024;
const DIGITS = 256;
const PASSES = 4;
const SLOT = 256;

export interface SortBuffers {
  /** u32 keys and payloads. The sorted result ends up here. */
  keys: GPUBuffer;
  values: GPUBuffer;
  /** Scratch of the same size. */
  keysAlt: GPUBuffer;
  valuesAlt: GPUBuffer;
}

/**
 * Stable LSD radix sort of 32-bit keys with a 32-bit payload.
 *
 * Digits are 8 bits wide. Without subgroups the narrow alternative (4 bits) is easier to rank but needs twice as many passes over
 * memory and twice as many dispatches. Here each block of 1024 elements is ranked by a small local sort instead, so a pass
 * costs histogram + prefix sum + scatter:
 *
 *     up to 1024 elements   1 dispatch in total
 *     up to 4096            4 passes of 3 dispatches
 *     beyond                4 passes of 5 dispatches
 */
export class RadixSort {
  private constructor(
    private readonly device: GPUDevice,
    private readonly scan: Scan,
    private readonly kernels: SortKernels,
  ) {}

  static create(device: GPUDevice, scan = Scan.create(device)): RadixSort {
    const smallLayout = computeLayout(device, 'sort.small', ['uniform', 'rw', 'rw']);
    const histogramLayout = computeLayout(device, 'sort.histogram', ['uniform', 'read', 'rw']);
    const scatterLayout = computeLayout(device, 'sort.scatter', ['uniform', 'read', 'read', 'rw', 'rw', 'read']);
    return new RadixSort(device, scan, {
      small: kernel(device, { label: 'sort.small', code: wgsl('sort_small'), layouts: [smallLayout] }),
      histogram: kernel(device, { label: 'sort.histogram', code: wgsl('sort_histogram'), layouts: [histogramLayout] }),
      scatter: kernel(device, { label: 'sort.scatter', code: wgsl('sort_scatter'), layouts: [scatterLayout] }),
      smallLayout, histogramLayout, scatterLayout,
    });
  }

  /** For any number of elements. SortJob.needs has less. */
  needs(): Kernel[] {
    const { small, histogram, scatter } = this.kernels;
    return [small, histogram, scatter, ...this.scan.needs()];
  }

  /** Binds one set of buffers. `capacity` is the largest count that will be sorted. */
  job(buffers: SortBuffers, capacity: number): SortJob {
    return new SortJob(this.device, this.scan, this.kernels, buffers, capacity);
  }
}

interface SortKernels {
  small: Kernel;
  histogram: Kernel;
  scatter: Kernel;
  smallLayout: GPUBindGroupLayout;
  histogramLayout: GPUBindGroupLayout;
  scatterLayout: GPUBindGroupLayout;
}

export class SortJob {
  /** { count, shift, blocks } per pass. */
  private readonly uniforms: GPUBuffer;
  private readonly table: GPUBuffer;
  private readonly tableScan: ScanJob;
  private readonly smallGroup: GPUBindGroup;
  private readonly histogramGroups: GPUBindGroup[] = [];
  private readonly scatterGroups: GPUBindGroup[] = [];
  private uploadedCount = -1;

  constructor(
    private readonly device: GPUDevice,
    private readonly scan: Scan,
    private readonly kernels: SortKernels,
    b: SortBuffers,
    private readonly capacity: number,
  ) {
    this.uniforms = device.createBuffer({ label: 'sort.passes', size: SLOT * PASSES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const entries = Math.max(1, Math.ceil(capacity / BLOCK)) * DIGITS;
    this.table = device.createBuffer({ label: 'sort.table', size: entries * 4, usage: GPUBufferUsage.STORAGE });
    this.tableScan = scan.job({ buffer: this.table, capacity: entries });
    const slot = (pass: number): GPUBufferBinding => ({ buffer: this.uniforms, offset: SLOT * pass, size: 16 });
    this.smallGroup = bind(device, kernels.smallLayout, [slot(0), b.keys, b.values], 'sort.small');
    for (let pass = 0; pass < PASSES; pass++) {
      const [ki, vi, ko, vo] = pass % 2 === 0 ? [b.keys, b.values, b.keysAlt, b.valuesAlt] : [b.keysAlt, b.valuesAlt, b.keys, b.values];
      this.histogramGroups.push(bind(device, kernels.histogramLayout, [slot(pass), ki, this.table], 'sort.histogram'));
      this.scatterGroups.push(bind(device, kernels.scatterLayout, [slot(pass), ki, vi, ko, vo, this.table], 'sort.scatter'));
    }
  }

  /** What sorting `count` elements takes. */
  needs(count: number): Kernel[] {
    const { small, histogram, scatter } = this.kernels;
    return count <= 1 ? [] : count <= BLOCK ? [small] : [histogram, scatter, ...this.scan.needs()];
  }

  /** Records the sort of the first `count` elements. As with Scan, all encodes in one submit must use the same count. */
  encode(pass: GPUComputePassEncoder, count: number): void {
    if (count > this.capacity) throw new RangeError(`sort of ${count} elements exceeds the job's capacity of ${this.capacity}`);
    if (count <= 1) return;
    const blocks = Math.ceil(count / BLOCK);
    if (count !== this.uploadedCount) {
      const words = new Uint32Array((SLOT / 4) * PASSES);
      for (let p = 0; p < PASSES; p++) words.set([count, p * 8, blocks], (SLOT / 4) * p);
      this.device.queue.writeBuffer(this.uniforms, 0, words);
      this.uploadedCount = count;
    }
    if (blocks === 1) {
      pass.setPipeline(this.kernels.small.pipeline);
      pass.setBindGroup(0, this.smallGroup);
      pass.dispatchWorkgroups(1);
      return;
    }
    for (let p = 0; p < PASSES; p++) {
      pass.setPipeline(this.kernels.histogram.pipeline);
      pass.setBindGroup(0, this.histogramGroups[p]!);
      pass.dispatchWorkgroups(blocks);
      this.tableScan.encode(pass, blocks * DIGITS);
      pass.setPipeline(this.kernels.scatter.pipeline);
      pass.setBindGroup(0, this.scatterGroups[p]!);
      pass.dispatchWorkgroups(blocks);
    }
  }

  destroy(): void {
    this.uniforms.destroy();
    this.table.destroy();
    this.tableScan.destroy();
  }
}
