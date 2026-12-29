import type { Quat, Vec3 } from '../../scene/types.ts';
import type { WorldBuffers } from '../buffers.ts';
import { areCompiled } from '../compile.ts';
import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { CNT, IA, PARAMS, POSE_WORDS } from '../layout.ts';
import { wgsl } from '../shader.ts';
import type { ManifoldSlot } from './adjacency.ts';
import { dispatchCounted, mostManifolds } from './dispatch.ts';

const RECORD_BYTES = 32;
/** The result, the counters, and the poses of a few bodies. */
const POSITIONS_AT = RECORD_BYTES + CNT.COUNT * 4;
const MOST_WATCHED = 32;
const SAMPLE_BYTES = POSITIONS_AT + MOST_WATCHED * POSE_WORDS * 4;
/** Readbacks in flight. When the GPU is further behind than this, samples are skipped rather than queued. */
const RING = 4;

/** One sample of the whole scene, a few frames old. */
export interface Measurement {
  tick: number;
  maxPenetration: number;
  maxJointError: number;
  meanJointError: number;
  kineticEnergy: number;
  brokenJoints: number;
  maxSpeed: number;
  /** The counter block, indexed by CNT. */
  counters: Uint32Array;
  /** Where the bodies given to encode() were. */
  positions: ReadonlyMap<number, Vec3>;
  turns: ReadonlyMap<number, Quat>;
}

/** Reduces the state of the scene to a handful of numbers on the GPU and hands them to the CPU without waiting for them. */
export class StatsPass {
  private readonly free: GPUBuffer[] = [];
  private readonly staging: GPUBuffer[] = [];
  private pending: { buffer: GPUBuffer; tick: number; watched: readonly number[] } | null = null;
  private destroyed = false;

  private constructor(
    private readonly device: GPUDevice,
    private readonly buffers: WorldBuffers,
    private readonly kernels: Record<'ofBodies' | 'ofManifolds' | 'ofJoints' | 'ofSprings' | 'merge', Kernel>,
    private readonly groups: readonly [GPUBindGroup, GPUBindGroup],
    private readonly records: GPUBuffer,
    private readonly regions: GPUBuffer,
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers): StatsPass {
    const layout = computeLayout(device, 'stats', ['uniform', 'uniform', 'read', 'read', 'read', 'read', 'read', 'read', 'read', 'rw']);
    const make = (entryPoint: string): Kernel =>
      kernel(device, { label: `stats.${entryPoint}`, code: wgsl('stats'), entryPoint, layouts: [layout] });
    const kernels = {
      ofBodies: make('ofBodies'), ofManifolds: make('ofManifolds'), ofJoints: make('ofJoints'), ofSprings: make('ofSprings'), merge: make('merge'),
    };
    const { caps } = buffers;
    const starts: number[] = [];
    let next = 1; // records[0] is the result
    for (const items of [caps.bodies, caps.manifolds, caps.joints, caps.springs]) {
      starts.push(next);
      next += Math.ceil(items / 64);
    }
    const records = device.createBuffer({ label: 'stats.records', size: next * RECORD_BYTES, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const regions = device.createBuffer({ label: 'stats.regions', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(regions, 0, new Uint32Array(starts));
    const b = buffers;
    const group = (slot: ManifoldSlot): GPUBindGroup => bind(device, layout, [
      b.params, regions, b.bodies, b.poses, b.velocities, b.manifolds[slot], b.joints, b.springs, b.counters, records,
    ], 'stats');
    return new StatsPass(device, buffers, kernels, [group(0), group(1)], records, regions);
  }

  needs(): Kernel[] { return Object.values(this.kernels); }

  /** Records a measurement of the substep whose contacts are in `slot`, unless the kernels or every staging buffer are still on their way. */
  encode(enc: GPUCommandEncoder, slot: ManifoldSlot, tick: number, bodies: readonly number[] = []): void {
    if (!areCompiled(this.needs())) return;
    const buffer = this.free.pop() ?? (this.staging.length < RING ? this.addStaging() : undefined);
    if (!buffer) return;
    const u = this.buffers.paramWords.u;
    const pass = enc.beginComputePass({ label: 'stats' });
    pass.setBindGroup(0, this.groups[slot]);
    pass.setPipeline(this.kernels.ofManifolds.pipeline);
    dispatchCounted(pass, this.buffers, IA.MANIFOLDS, mostManifolds(this.buffers));
    for (const [count, items] of [
      [this.kernels.ofBodies, u[PARAMS.bodyCount]!], [this.kernels.ofJoints, u[PARAMS.jointCount]!], [this.kernels.ofSprings, u[PARAMS.springCount]!],
    ] as const) {
      if (items === 0) continue;
      pass.setPipeline(count.pipeline);
      pass.dispatchWorkgroups(Math.ceil(items / 64));
    }
    pass.setPipeline(this.kernels.merge.pipeline);
    pass.dispatchWorkgroups(1);
    pass.end();
    enc.copyBufferToBuffer(this.records, 0, buffer, 0, RECORD_BYTES);
    enc.copyBufferToBuffer(this.buffers.counters, 0, buffer, RECORD_BYTES, CNT.COUNT * 4);
    const watched = bodies.slice(0, MOST_WATCHED);
    watched.forEach((body, i) => enc.copyBufferToBuffer(this.buffers.poses, body * POSE_WORDS * 4, buffer, POSITIONS_AT + 32 * i, 32));
    this.pending = { buffer, tick, watched };
  }

  /** Call after the submit that contains encode(). Resolves to null when nothing was recorded or the world is gone. */
  async collect(): Promise<Measurement | null> {
    const { pending } = this;
    this.pending = null;
    if (!pending) return null;
    const { buffer, tick, watched } = pending;
    try {
      await buffer.mapAsync(GPUMapMode.READ);
    } catch {
      return null; // destroyed, or the device was lost
    }
    const bytes = buffer.getMappedRange().slice(0);
    buffer.unmap();
    if (this.destroyed) return null;
    this.free.push(buffer);
    const r = new Float32Array(bytes, 0, RECORD_BYTES / 4);
    return {
      tick, maxPenetration: r[0]!, maxJointError: r[1]!, meanJointError: r[3]! > 0 ? r[2]! / r[3]! : 0, kineticEnergy: r[4]!, brokenJoints: r[5]!,
      maxSpeed: r[6]!, counters: new Uint32Array(bytes, RECORD_BYTES, CNT.COUNT),
      positions: new Map(watched.map((body, i) => [body, [...new Float32Array(bytes, POSITIONS_AT + 32 * i, 3)] as Vec3])),
      turns: new Map(watched.map((body, i) => [body, [...new Float32Array(bytes, POSITIONS_AT + 32 * i + 16, 4)] as Quat])),
    };
  }

  destroy(): void {
    this.destroyed = true;
    for (const b of [this.records, this.regions, ...this.staging]) b.destroy();
  }

  private addStaging(): GPUBuffer {
    const buffer = this.device.createBuffer({ label: 'stats.staging', size: SAMPLE_BYTES, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    this.staging.push(buffer);
    return buffer;
  }
}
