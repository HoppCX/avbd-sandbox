import type { Vec3 } from '../../scene/types.ts';
import type { PickHit } from '../../sim/types.ts';
import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, type Kernel } from '../kernel.ts';
import { BF, NONE } from '../layout.ts';
import { wgsl } from '../shader.ts';

const ANSWER_BYTES = 80;
/** Queries in flight. The GPU normally trails by two or three frames, so a hover query per frame uses about three. */
const RING = 8;

export interface CastOptions {
  /** Metres. Default 1e6. */
  maxDistance?: number;
  /** A body to look through. */
  except?: number;
  /** The body in whose frame the ray is given. */
  from?: number;
  /** For hover queries that will be asked again next frame: resolves to null at once, instead of queueing, when the ring is full. */
  droppable?: boolean;
}

interface Slot {
  query: GPUBuffer;
  answer: GPUBuffer;
  staging: GPUBuffer;
  group: GPUBindGroup;
}

interface Waiting {
  words: Float32Array<ArrayBuffer>;
  resolve: (hit: PickHit | null) => void;
}

/**
 * Closest hit of a ray with every collider and plane, at the current poses.
 *
 * Results arrive asynchronously, usually a few frames later; nothing ever blocks. Each query has its own buffers from a ring, so
 * cast() may be called at any rate: when the ring is full, queries wait their turn in order, or are dropped if they allow it.
 *
 * `collider` in the result is PLANE_BIT | index for planes. The tree must have been built at least once (Broadphase.encodeTree) and
 * should be refitted after the solve (Broadphase.encodeRefit), otherwise bodies that were pushed far in the last substep can be missed.
 */
export class Raycaster {
  private readonly free: Slot[] = [];
  private readonly slots: Slot[] = [];
  private readonly waiting: Waiting[] = [];
  private destroyed = false;
  private withHulls: Kernel | null = null;

  private constructor(
    private readonly device: GPUDevice,
    private readonly buffers: WorldBuffers,
    private readonly plain: Kernel,
    private readonly layout: GPUBindGroupLayout,
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers): Raycaster {
    const layout = computeLayout(device, 'raycast', ['uniform', 'uniform', 'read', 'read', 'read', 'read', 'read', 'read', 'rw']);
    return new Raycaster(device, buffers, kernelOf(device, layout, false), layout);
  }

  needs(): Kernel[] { return [this.wanted]; }

  /** Hulls take a kernel of their own, compiled when there is the first. */
  private get wanted(): Kernel { return this.buffers.holds.hulls ? (this.withHulls ??= kernelOf(this.device, this.layout, true)) : this.plain; }

  /** Records and submits its own command buffer, once needs() are compiled. The direction need not be normalised; a zero or non-finite ray hits nothing. */
  cast(origin: Vec3, direction: Vec3, options: CastOptions = {}): Promise<PickHit | null> {
    const length = Math.hypot(...direction);
    if (this.destroyed || !(length > 0) || !Number.isFinite(length) || !origin.every(Number.isFinite)) return Promise.resolve(null);
    const words = new Float32Array(12);
    words.set(origin, 0);
    words[3] = Math.min(options.maxDistance ?? 1e6, 1e15);
    words.set(direction.map((x) => x / length), 4);
    new Uint32Array(words.buffer).set([options.except ?? NONE, options.from ?? NONE], 7);
    const slot = this.free.pop() ?? (this.slots.length < RING ? this.addSlot() : undefined);
    if (!slot && options.droppable) return Promise.resolve(null);
    return new Promise((resolve) => {
      if (slot) void this.run(slot, { words, resolve });
      else this.waiting.push({ words, resolve });
    });
  }

  /** Pending queries resolve to null. */
  destroy(): void {
    this.destroyed = true;
    for (const w of this.waiting.splice(0)) w.resolve(null);
    for (const s of this.slots) { s.query.destroy(); s.answer.destroy(); s.staging.destroy(); }
  }

  private addSlot(): Slot {
    const { device, buffers: b } = this;
    const { UNIFORM, STORAGE, COPY_DST, COPY_SRC, MAP_READ } = GPUBufferUsage;
    const query = device.createBuffer({ label: 'raycast.query', size: 48, usage: UNIFORM | COPY_DST });
    const answer = device.createBuffer({ label: 'raycast.answer', size: ANSWER_BYTES, usage: STORAGE | COPY_SRC });
    const staging = device.createBuffer({ label: 'raycast.staging', size: ANSWER_BYTES, usage: COPY_DST | MAP_READ });
    const group = bind(device, this.layout, [b.params, query, b.bvh, b.leaves, b.colliders, b.planes, b.poses, b.bodies, answer], 'raycast');
    const slot = { query, answer, staging, group };
    this.slots.push(slot);
    return slot;
  }

  private async run(slot: Slot, request: Waiting): Promise<void> {
    this.device.queue.writeBuffer(slot.query, 0, request.words);
    const encoder = this.device.createCommandEncoder({ label: 'raycast' });
    const pass = encoder.beginComputePass({ label: 'raycast' });
    // A hull may have come since the caller made sure of needs(). This ray then passes through it.
    pass.setPipeline((this.wanted.compiled ? this.wanted : this.plain).pipeline);
    pass.setBindGroup(0, slot.group);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(slot.answer, 0, slot.staging, 0, ANSWER_BYTES);
    this.device.queue.submit([encoder.finish()]);
    try {
      await slot.staging.mapAsync(GPUMapMode.READ);
    } catch {
      // The raycaster was destroyed or the device was lost while the query was in flight.
      request.resolve(null);
      return;
    }
    const hit = decode(slot.staging.getMappedRange());
    slot.staging.unmap();
    const next = this.waiting.shift();
    if (next) void this.run(slot, next);
    else this.free.push(slot);
    request.resolve(hit);
  }
}

const kernelOf = (device: GPUDevice, layout: GPUBindGroupLayout, hulls: boolean): Kernel =>
  kernel(device, { label: hulls ? 'raycast.hulls' : 'raycast', code: `${wgsl('raycast_query')}\n#import "${hulls ? 'ray_hull' : 'ray_no_hull'}"\n`, late: hulls, layouts: [layout] });

/** Mirrors struct Answer in raycast_query.wgsl. */
function decode(bytes: ArrayBuffer): PickHit | null {
  const f = new Float32Array(bytes), u = new Uint32Array(bytes);
  if (u[11] === NONE) return null;
  return {
    point: [f[0]!, f[1]!, f[2]!],
    distance: f[3]!,
    normal: [f[4]!, f[5]!, f[6]!],
    body: u[7]!,
    local: [f[8]!, f[9]!, f[10]!],
    collider: u[11]!,
    dynamic: (u[12]! & BF.DYNAMIC) !== 0,
    rotation: [f[16]!, f[17]!, f[18]!, f[19]!],
  };
}
