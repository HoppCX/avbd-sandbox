import type { Vec3 } from '../../scene/types.ts';
import type { Impact, ImpactKind } from '../../sim/types.ts';
import { BREAK_LOG, type WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, createKernel } from '../kernel.ts';
import { IA } from '../layout.ts';
import { wgsl } from '../shader.ts';
import type { ManifoldSlot } from './adjacency.ts';
import { dispatchCounted, mostManifolds } from './dispatch.ts';

/** Slots of the list: the first ones for contacts, the rest for links that gave way. */
const SLOTS = 256;
const HIT_SLOTS = 192;
/** Of approach, m/s, on top of what one step of gravity gives. Slower contacts are no impacts. */
const MIN_SPEED = 0.25;
export const IMPACT_CAPACITY = SLOTS;
export const IMPACT_WORDS = 20;
/** Copies on their way to the processor. When the GPU is further behind than this, ticks are left out. */
const RING = 4;
const KINDS: readonly (ImpactKind | null)[] = [null, 'hit', 'break', 'tear'];

type Entry = 'strike' | 'gather' | 'part' | 'gatherLinks';

/**
 * Finds the strongest impacts of a tick, and the links that gave way in it. One dispatch over the contacts per substep, next to the forty or so of
 * the solver, and three small ones. The list has empty entries (kind 0) where nothing happened.
 *
 *     encodeStart(enc); per substep, after the iterations and before the velocities: encode(pass, slot); at the end: encodeLinks(pass); encodeEnd(enc)
 */
export class ImpactPass {
  private readonly free: GPUBuffer[] = [];
  private readonly staging: GPUBuffer[] = [];
  private pending: { buffer: GPUBuffer; tick: number } | null = null;
  private destroyed = false;

  private constructor(
    private readonly device: GPUDevice, private readonly buffers: WorldBuffers, private readonly kernels: Record<Entry, GPUComputePipeline>,
    private readonly groups: { shared: GPUBindGroup; contacts: readonly [GPUBindGroup, GPUBindGroup]; links: GPUBindGroup },
    /** Impact[] of wgsl/impact.wgsl. */
    readonly list: GPUBuffer, private readonly keys: GPUBuffer,
  ) {}

  /** What gave way before anybody listened is old news. Not when it is made: the world may be gone by the time the kernels are compiled. */
  forget(): void { this.device.queue.writeBuffer(this.buffers.breaks, 0, new Uint32Array(1)); }

  /** `matters` has a word per body: see the matters field in wgsl/impact.wgsl. */
  static async create(device: GPUDevice, buffers: WorldBuffers, matters: GPUBuffer): Promise<ImpactPass> {
    const shared = computeLayout(device, 'impacts', ['uniform', 'read', 'read', 'rw', 'rw', 'read']);
    const contacts = computeLayout(device, 'impacts.contacts', ['read', 'read', 'read']);
    const links = computeLayout(device, 'impacts.links', ['read', 'read', 'rw']);
    const kernel = (entryPoint: Entry, own: GPUBindGroupLayout): Promise<GPUComputePipeline> => createKernel(device, {
      label: `impacts.${entryPoint}`, code: wgsl('impacts'), entryPoint, layouts: [shared, own], defines: { SLOTS, HIT_SLOTS, MIN_SPEED },
    });
    const [strike, gather, part, gatherLinks] = await Promise.all([
      kernel('strike', contacts), kernel('gather', contacts), kernel('part', links), kernel('gatherLinks', links),
    ]);
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    const list = device.createBuffer({ label: 'impacts', size: SLOTS * IMPACT_WORDS * 4, usage });
    const keys = device.createBuffer({ label: 'impacts.keys', size: SLOTS * 4, usage });
    const b = buffers;
    const perSlot = (slot: ManifoldSlot): GPUBindGroup => bind(device, contacts, [b.manifolds[slot], b.bodies, b.counters], 'impacts.contacts');
    return new ImpactPass(device, buffers, { strike, gather, part, gatherLinks }, {
      shared: bind(device, shared, [b.params, b.velocities, b.poses, keys, list, matters], 'impacts'),
      contacts: [perSlot(0), perSlot(1)], links: bind(device, links, [b.joints, b.springs, b.breaks], 'impacts.links'),
    }, list, keys);
  }

  encodeStart(enc: GPUCommandEncoder): void { enc.clearBuffer(this.list); }

  /** The contacts of the substep whose manifolds are in `slot`. */
  encode(pass: GPUComputePassEncoder, slot: ManifoldSlot): void {
    pass.setBindGroup(0, this.groups.shared);
    pass.setBindGroup(1, this.groups.contacts[slot]);
    pass.setPipeline(this.kernels.strike);
    dispatchCounted(pass, this.buffers, IA.MANIFOLDS, mostManifolds(this.buffers));
    pass.setPipeline(this.kernels.gather);
    pass.dispatchWorkgroups(Math.ceil(HIT_SLOTS / 64));
  }

  /** Links that broke in the tick, or were cut since the last one. */
  encodeLinks(pass: GPUComputePassEncoder): void {
    pass.setBindGroup(0, this.groups.shared);
    pass.setBindGroup(1, this.groups.links);
    pass.setPipeline(this.kernels.part);
    pass.dispatchWorkgroups(Math.ceil(BREAK_LOG / 64));
    pass.setPipeline(this.kernels.gatherLinks);
    pass.dispatchWorkgroups(Math.ceil((SLOTS - HIT_SLOTS) / 64));
  }

  encodeEnd(enc: GPUCommandEncoder): void { enc.clearBuffer(this.buffers.breaks, 0, 4); }

  /** Sends the list to the processor, unless every staging buffer is still in flight. Call collect() after the submit. */
  encodeReport(enc: GPUCommandEncoder, tick: number): void {
    const buffer = this.free.pop() ?? (this.staging.length < RING ? this.addStaging() : undefined);
    if (!buffer) return;
    enc.copyBufferToBuffer(this.list, 0, buffer, 0, this.list.size);
    this.pending = { buffer, tick };
  }

  /** Resolves to the impacts of a tick without the names of the bodies' substances, which the world adds. */
  async collect(): Promise<RawImpact[]> {
    const { pending } = this;
    this.pending = null;
    if (!pending) return [];
    const { buffer, tick } = pending;
    try {
      await buffer.mapAsync(GPUMapMode.READ);
    } catch {
      return []; // destroyed, or the device was lost
    }
    const f = new Float32Array(buffer.getMappedRange()), u = new Uint32Array(f.buffer);
    const out: RawImpact[] = [];
    const vec = (at: number): Vec3 => [f[at]!, f[at + 1]!, f[at + 2]!];
    for (let at = 0; at < u.length; at += IMPACT_WORDS) {
      const kind = KINDS[u[at + 19]!];
      if (!kind) continue;
      out.push({
        tick, kind, point: vec(at), speed: f[at + 3]!, normal: vec(at + 4), impulse: f[at + 7]!, drift: vec(at + 8), energy: f[at + 11]!,
        slide: Math.hypot(...vec(at + 12)), reach: f[at + 15]!, bodyA: u[at + 16]!, bodyB: u[at + 17]!,
      });
    }
    buffer.unmap();
    if (this.destroyed) return [];
    this.free.push(buffer);
    return out;
  }

  destroy(): void {
    this.destroyed = true;
    for (const b of [this.list, this.keys, ...this.staging]) b.destroy();
  }

  private addStaging(): GPUBuffer {
    const buffer = this.device.createBuffer({ label: 'impacts.staging', size: this.list.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    this.staging.push(buffer);
    return buffer;
  }
}

export type RawImpact = Omit<Impact, 'a' | 'b'> & { bodyA: number; bodyB: number };
