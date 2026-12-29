// Dust, chips and sparks: what blows and breaks throw up. The GPU makes them from the list of impacts, one small dispatch per tick; their motion is a
// formula in wgsl/particles.wgsl, so a frame only has to ask where they are at the moment it shows.
//
//   chips    solid, drawn as instances with everything else (InstanceStage runs their kernel)
//   dust     gathered at half resolution without sorting, then laid over the lit picture
//   sparks   streaks on top of that

import './particle-modules.ts';
import { bind, computeLayout, kernel, type Kernel } from '../gpu/kernel.ts';
import { IMPACT_WORDS } from '../gpu/passes/impacts.ts';
import type { Rgb } from './color.ts';
import type { RenderWorld } from '../sim/types.ts';
import type { Vec3 } from '../scene/types.ts';
import { B, COMPUTE, FRAGMENT, Source, VERTEX, drawing, group, groupLayout, type Drawing } from './gpu.ts';
import { CHIPS } from './instances.ts';
import { renderWgsl } from './modules.ts';
import { SCENE_FORMAT } from './pipelines.ts';
import { UniformStruct } from './uniforms.ts';

/** Particles of each kind that exist at once. New ones take the place of the oldest. */
const DUST = 4096, SPARKS = 1024;
const MOTES = DUST + CHIPS + SPARKS;
const DEFINES = { DUST, CHIPS, SPARKS };
const MOTE_BYTES = 48, LIVE_BYTES = 48, STATE_BYTES = 48;
/** Puffs and blasts per tick. */
const MOST_CALLS = 8;
/** Seconds of simulated time after the latest particle in which there may still be one to draw. */
const LONGEST_LIFE = 6;
const RING = 4;

/** Where dust and light are worth nothing, there is no ground this low. */
const NO_GROUND = -1e9;

/** Dust that a tool throws up: a blast drives a ring of `radius` before it, everything else a small cloud. */
export interface Call { kind: 'blast' | 'puff'; at: Vec3; radius: number }

const createClock = () => new UniformStruct('Clock', {
  now: 'f32', tick: 'f32', gravity: 'f32', ground: 'f32', share: 'f32', seed: 'u32', floor: 'vec4f',
});

type Kernels = Record<'ask' | 'settle' | 'emit' | 'forget' | 'place' | 'chips', Kernel>;
interface Layouts { emit: GPUBindGroupLayout; place: GPUBindGroupLayout; chips: GPUBindGroupLayout; live: GPUBindGroupLayout; sheets: GPUBindGroupLayout }

export class ParticleStage {
  private readonly motes: GPUBuffer;
  private readonly state: GPUBuffer;
  private readonly live: GPUBuffer;
  private readonly draws: GPUBuffer;
  private readonly calls: GPUBuffer;
  private readonly clock = createClock();
  /** The clock of the tick being recorded, and that of the frame. */
  private readonly tickClock: GPUBuffer;
  private readonly frameClock: GPUBuffer;
  /** Bound where there is no shadow map; the shader does not look at it then. */
  private readonly noShadow: GPUTexture;
  private readonly noShadowView: GPUTextureView;
  private readonly compare: GPUSampler;
  private readonly liveGroup: GPUBindGroup;
  private asked: Call[] = [];
  private world: RenderWorld | null = null;
  private emission: { impacts: GPUBuffer; materials: GPUBuffer; blows: GPUBindGroup; calls: GPUBindGroup } | null = null;
  private placing: { shadow: GPUTextureView; group: GPUBindGroup } | null = null;
  private chipGroup: { insts: GPUBuffer; group: GPUBindGroup } | null = null;
  private targets: { width: number; height: number; textures: GPUTexture[]; views: GPUTextureView[]; group: GPUBindGroup } | null = null;
  /** Tick of the latest emission recorded, to notice when time was turned back. */
  private latest = 0;
  private seed = 0;
  /** Heads of the rings as last read back, and the tick in which they last moved. Without news for long enough nothing is drawn. */
  private heads = '';
  private lively = -Infinity;
  private readonly staging: { buffer: GPUBuffer; busy: boolean }[] = [];
  private pending: { buffer: GPUBuffer; busy: boolean; tick: number } | null = null;
  private destroyed = false;

  private constructor(
    private readonly device: GPUDevice, private readonly frame: GPUBuffer, private readonly frameGroup: GPUBindGroup,
    private readonly layouts: Layouts, private readonly kernels: Kernels,
    private readonly pipelines: { puffs: Drawing; compose: Drawing; sparks: Drawing },
  ) {
    const { STORAGE, COPY_DST, COPY_SRC, UNIFORM, INDIRECT } = GPUBufferUsage;
    const make = (label: string, size: number, usage: number): GPUBuffer => device.createBuffer({ label, size, usage: usage | COPY_DST });
    this.motes = make('motes', MOTES * MOTE_BYTES, STORAGE | COPY_SRC);
    this.state = make('mote state', STATE_BYTES, STORAGE | COPY_SRC);
    this.live = make('live motes', (DUST + SPARKS) * LIVE_BYTES, STORAGE | COPY_SRC);
    this.draws = make('mote draws', 32, STORAGE | INDIRECT | COPY_SRC);
    this.calls = make('dust calls', MOST_CALLS * IMPACT_WORDS * 4, STORAGE);
    this.tickClock = make('tick clock', this.clock.words * 4, UNIFORM);
    this.frameClock = make('frame clock', this.clock.words * 4, UNIFORM);
    this.noShadow = device.createTexture({ label: 'no shadow', size: [1, 1, 1], format: 'depth32float', usage: GPUTextureUsage.TEXTURE_BINDING });
    this.noShadowView = this.noShadow.createView({ dimension: '2d-array' });
    this.compare = device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
    this.liveGroup = group(device, layouts.live, [this.live]);
  }

  static async create(device: GPUDevice, frame: GPUBuffer, frameLayout: GPUBindGroupLayout, visibility: GPUBindGroupLayout): Promise<ParticleStage> {
    const layouts: Layouts = {
      emit: computeLayout(device, 'emit motes', ['uniform', 'read', 'read', 'rw', 'rw']),
      place: groupLayout(device, 'place motes', COMPUTE, [B.uniform, B.uniform, B.read, B.rw, B.rw, B.depthArray, { sampler: { type: 'comparison' } }]),
      chips: computeLayout(device, 'chips', ['uniform', 'uniform', 'read', 'rw']),
      live: groupLayout(device, 'live motes', VERTEX | FRAGMENT, [B.read]),
      sheets: groupLayout(device, 'dust sheets', FRAGMENT, [B.texture, B.texture]),
    };
    const compute = (module: string, entryPoint: string, layout: GPUBindGroupLayout): Kernel =>
      kernel(device, { label: `${module} ${entryPoint}`, code: renderWgsl(module), entryPoint, layouts: [layout], defines: DEFINES, rank: 0 });
    const source = new Source(device, 'particles', renderWgsl('particles_draw'), DEFINES);
    const draw = (label: string, vertex: string, fragment: string, own: GPUBindGroupLayout, targets: GPUColorTargetState[]): Drawing => drawing(device, source, (module) => ({
      label, layout: device.createPipelineLayout({ bindGroupLayouts: [frameLayout, own, visibility] }),
      vertex: { module, entryPoint: vertex }, fragment: { module, entryPoint: fragment, targets },
    }), 0);
    const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one' }, fade: GPUBlendComponent = { srcFactor: 'zero', dstFactor: 'one-minus-src' };
    const over: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
    const onScene: GPUColorTargetState[] = [{ format: SCENE_FORMAT, blend: { color: over, alpha: over } }];
    const kernels: Kernels = {
      ask: compute('particles_emit', 'ask', layouts.emit), settle: compute('particles_emit', 'settle', layouts.emit), emit: compute('particles_emit', 'emit', layouts.emit),
      forget: compute('particles_emit', 'forget', layouts.emit), place: compute('particles_place', 'main', layouts.place), chips: compute('particles_chips', 'main', layouts.chips),
    };
    const pipelines = {
      puffs: draw('puffs', 'puff', 'haziness', layouts.live, [{ format: 'rgba16float', blend: { color: add, alpha: add } }, { format: 'r8unorm', blend: { color: fade, alpha: fade } }]),
      compose: draw('dust over scene', 'sheet', 'compose', layouts.sheets, onScene), sparks: draw('sparks', 'spark', 'glow', layouts.live, onScene),
    };
    await Promise.all([...Object.values(kernels), ...Object.values(pipelines)].map((p) => p.ready));
    return new ParticleStage(device, frame, group(device, frameLayout, [frame]), layouts, kernels, pipelines);
  }

  /** Nothing of the previous world is left behind. */
  setWorld(world: RenderWorld | null): void {
    if (world === this.world) return;
    this.world = world;
    this.emission = null;
    this.asked = [];
    this.latest = 0;
    this.heads = '';
    this.lively = -Infinity;
    const enc = this.device.createCommandEncoder({ label: 'clear motes' });
    enc.clearBuffer(this.motes);
    enc.clearBuffer(this.state);
    this.device.queue.submit([enc.finish()]);
    // All there is may go up in the first tick: State.room.
    this.device.queue.writeBuffer(this.state, 24, new Float32Array([DUST, CHIPS, SPARKS]));
  }

  /** Dust for the next tick. */
  call(call: Call): void { if (this.asked.length < MOST_CALLS) this.asked.push(call); }

  /** Records the particles of the tick just recorded in `enc`, which has to be submitted before the next one. */
  encodeTick(enc: GPUCommandEncoder, share: number, floor: Rgb): void {
    this.collect();
    const { world, device } = this, time = world?.clock;
    if (!world?.impacts || !time) return;
    const { impacts: { buffer: impacts }, materials } = world;
    if (this.emission?.impacts !== impacts || this.emission.materials !== materials) {
      const over = (list: GPUBuffer): GPUBindGroup => bind(device, this.layouts.emit, [this.tickClock, list, materials, this.motes, this.state], 'emit motes');
      this.emission = { impacts, materials, blows: over(impacts), calls: over(this.calls) };
    }
    this.writeClock(this.tickClock, time.tick, share, floor);
    const { blows, calls } = this.emission;
    const lists: [GPUBindGroup, number][] = [[blows, world.impacts.capacity]];
    if (this.asked.length > 0) {
      this.writeCalls();
      lists.push([calls, MOST_CALLS]);
    }
    const pass = enc.beginComputePass({ label: 'emit motes' });
    pass.setBindGroup(0, blows);
    if (time.tick <= this.latest) {
      pass.setPipeline(this.kernels.forget.pipeline);
      pass.dispatchWorkgroups(Math.ceil(MOTES / 64));
      this.lively = Math.min(this.lively, time.tick);
    }
    this.latest = time.tick;
    const each = ({ pipeline }: Kernel): void => {
      pass.setPipeline(pipeline);
      for (const [list, size] of lists) {
        pass.setBindGroup(0, list);
        pass.dispatchWorkgroups(Math.ceil(size / 64));
      }
    };
    each(this.kernels.ask);
    pass.setPipeline(this.kernels.settle.pipeline);
    pass.dispatchWorkgroups(1);
    each(this.kernels.emit);
    pass.end();
    this.encodeNews(enc, time.tick);
  }

  /** Fetches the news of the latest tick, whose encoder has been submitted by now. */
  private collect(): void {
    const slot = this.pending;
    this.pending = null;
    if (!slot) return;
    const { world } = this;
    slot.buffer.mapAsync(GPUMapMode.READ).then(() => {
      const heads = new Uint32Array(slot.buffer.getMappedRange()).join();
      slot.buffer.unmap();
      slot.busy = false;
      if (world !== this.world || heads === this.heads) return;
      this.heads = heads;
      if (heads !== '0,0,0,0') this.lively = Math.max(this.lively, slot.tick);
    }, () => { /* The device was lost or the renderer destroyed. */ });
  }

  /** True if there may be something in the air or on the ground at a moment. Known a few frames late, which costs a first blow its first 50 ms. */
  active(moment: number): boolean {
    const time = this.world?.clock;
    return time !== undefined && moment * time.tickSeconds < this.lively * time.tickSeconds + LONGEST_LIFE;
  }

  /** Sets the moment on show. Call once per frame, before anything below. */
  prepare(moment: number, share: number, floor: Rgb): void {
    this.collect();
    this.writeClock(this.frameClock, moment, share, floor);
    this.device.queue.writeBuffer(this.draws, 0, new Uint32Array([6, 0, 0, 0, 6, 0, 0, 0]));
  }

  /** Writes frame.chipCount instances behind the visuals and springs. */
  encodeChips(pass: GPUComputePassEncoder, insts: GPUBuffer): void {
    if (this.chipGroup?.insts !== insts) {
      this.chipGroup = { insts, group: bind(this.device, this.layouts.chips, [this.frame, this.frameClock, this.motes, insts], 'chips') };
    }
    pass.setPipeline(this.kernels.chips.pipeline);
    pass.setBindGroup(0, this.chipGroup.group);
    pass.dispatchWorkgroups(Math.ceil(CHIPS / 64));
  }

  /** After the shadow maps are drawn, if there are any. */
  encodePlaces(enc: GPUCommandEncoder, shadowMap: GPUTextureView | null): void {
    const shadow = shadowMap ?? this.noShadowView;
    if (this.placing?.shadow !== shadow) {
      this.placing = { shadow, group: group(this.device, this.layouts.place, [this.frame, this.frameClock, this.motes, this.live, this.draws, shadow, this.compare]) };
    }
    const pass = enc.beginComputePass({ label: 'place motes' });
    pass.setPipeline(this.kernels.place.pipeline);
    pass.setBindGroup(0, this.placing.group);
    pass.dispatchWorkgroups(Math.ceil((DUST + SPARKS) / 64));
    pass.end();
  }

  /** Draws dust and sparks over the lit picture `scene` of the given size. `visibility` holds the depths to test against. */
  draw(enc: GPUCommandEncoder, scene: GPUTextureView, width: number, height: number, visibility: GPUBindGroup): void {
    const { views, group: sheets } = this.ensureTargets(width, height), { puffs, compose, sparks } = this.pipelines;
    const gather = enc.beginRenderPass({
      label: 'dust', colorAttachments: [
        { view: views[0]!, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }, { view: views[1]!, loadOp: 'clear', storeOp: 'store', clearValue: [1, 1, 1, 1] },
      ],
    });
    gather.setBindGroup(0, this.frameGroup);
    gather.setBindGroup(1, this.liveGroup);
    gather.setBindGroup(2, visibility);
    gather.setPipeline(puffs.pipeline);
    gather.drawIndirect(this.draws, 0);
    gather.end();
    const pass = enc.beginRenderPass({ label: 'particles', colorAttachments: [{ view: scene, loadOp: 'load', storeOp: 'store' }] });
    pass.setBindGroup(0, this.frameGroup);
    pass.setBindGroup(2, visibility);
    pass.setPipeline(compose.pipeline);
    pass.setBindGroup(1, sheets);
    pass.draw(3);
    pass.setPipeline(sparks.pipeline);
    pass.setBindGroup(1, this.liveGroup);
    pass.drawIndirect(this.draws, 16);
    pass.end();
  }

  /** For tests. */
  get debug(): { motes: GPUBuffer; live: GPUBuffer; draws: GPUBuffer; dust: number; chips: number; sparks: number } {
    return { motes: this.motes, live: this.live, draws: this.draws, dust: DUST, chips: CHIPS, sparks: SPARKS };
  }

  destroy(): void {
    this.destroyed = true;
    this.releaseTargets();
    this.noShadow.destroy();
    for (const b of [this.motes, this.state, this.live, this.draws, this.calls, this.tickClock, this.frameClock, ...this.staging.map((s) => s.buffer)]) b.destroy();
  }

  private writeClock(to: GPUBuffer, now: number, share: number, floor: Rgb): void {
    const { clock, world } = this, time = world!.clock!;
    clock.set('now', [now, time.tickSeconds, time.gravity, world!.groundY ?? NO_GROUND, share]);
    clock.setU('seed', [++this.seed]);
    clock.set('floor', floor);
    this.device.queue.writeBuffer(to, 0, clock.f);
  }

  /** Calls are impacts of kinds that only this stage knows. */
  private writeCalls(): void {
    const f = new Float32Array(MOST_CALLS * IMPACT_WORDS), u = new Uint32Array(f.buffer);
    this.asked.splice(0).forEach(({ kind, at, radius }, i) => {
      const to = i * IMPACT_WORDS;
      f.set(at, to);
      f[to + 15] = radius;
      u[to + 19] = kind === 'blast' ? 8 : 9;
    });
    this.device.queue.writeBuffer(this.calls, 0, f);
  }

  private encodeNews(enc: GPUCommandEncoder, tick: number): void {
    let slot = this.staging.find((s) => !s.busy);
    if (!slot) {
      if (this.staging.length >= RING || this.destroyed) return;
      slot = { buffer: this.device.createBuffer({ label: 'mote news', size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), busy: false };
      this.staging.push(slot);
    }
    slot.busy = true;
    enc.copyBufferToBuffer(this.state, 0, slot.buffer, 0, 12);
    this.pending = Object.assign(slot, { tick });
  }

  private ensureTargets(sceneWidth: number, sceneHeight: number): NonNullable<ParticleStage['targets']> {
    const width = Math.max(1, sceneWidth >> 1), height = Math.max(1, sceneHeight >> 1);
    if (this.targets?.width !== width || this.targets.height !== height) {
      this.releaseTargets();
      const textures = (['rgba16float', 'r8unorm'] as const).map((format) => this.device.createTexture({
        label: 'dust', size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      }));
      const views = textures.map((t) => t.createView());
      this.targets = { width, height, textures, views, group: group(this.device, this.layouts.sheets, views) };
    }
    return this.targets!;
  }

  private releaseTargets(): void {
    this.targets?.textures.forEach((t) => t.destroy());
    this.targets = null;
  }
}
