// Lighting by rays: the sun's soft shadows and ambient occlusion, traced through the physics BVH.
//
//   scene       records and trees of what is drawn this frame (trace-scene.ts)
//   prepass     depth as always, plus a key per pixel that says what is seen there
//   reproject   what does each pixel remember, and which pixels need rays?   -> queue
//   rays        indirect dispatch over the queue
//   accumulate  running averages, as long as the light around them has not changed
//   filter      the sun within its penumbra, the sky over a few blocks of pixels; both retreat as rays add up
//   compose     the visibility texture that all lit shaders read
//
// While something moves, a quarter of the pixels send one sun and one sky ray per frame, plus those near a shadow's edge or newly in
// view, up to a fixed budget (trace_queue.wgsl). When everything has come to rest the averages grow to 250 rays, the filters switch
// themselves off, and the queue stays empty.

import './trace-modules.ts';
import type { Pending } from '../gpu/compile.ts';
import { createKernel, kernel as background, type Kernel } from '../gpu/kernel.ts';
import type { RenderWorld } from '../sim/types.ts';
import { allocate, B, COMPUTE, group, groupLayout, type Drawing } from './gpu.ts';
import type { CameraFrame } from './math.ts';
import { renderWgsl } from './modules.ts';
import { KEY_FORMAT, taggedHulls, taggedPieces, taggedPipelines, type SceneLayouts, type ScenePipelines } from './pipelines.ts';
import type { Skin } from './surfaces.ts';
import { TF, createTraceStruct } from './trace-frame.ts';
import { TraceScene } from './trace-scene.ts';
import { dispatch, type VisibilitySource, type VisibilityTargets } from './visibility.ts';

const TILE = 8;
/**
 * Rays per frame, however large the window: scouts first, then everybody else. At 1920x1080 the scouts are one pixel in four; from there on
 * they get sparser. Each scout sends up to one sun and one sky ray once it has a history.
 */
const SCOUTS = 550_000, BUDGET = 700_000;
/** The budget is this many times larger while nothing moves: then a frame has no other work, and the picture is finished sooner. */
const STILL = 4;
/** Rays behind a finished pixel, as in trace_history.wgsl, and a few frames for those that start late. */
const SETTLED = 250, LATE = 10;
/** Reach of the ambient occlusion rays, as a share of the distance the camera looks at. */
const SKY_REACH = 0.3;

const LIGHT_LABELS = ['trace light a', 'trace light b'] as const;

/** Scouts among every 4x4 pixels. */
const scoutsPerBlock = (pixels: number): number => Math.min(4, Math.max(1, Math.floor((16 * SCOUTS) / pixels)));

type Parity = 0 | 1;
type Kernels = Awaited<ReturnType<typeof createKernels>>;

const RAYS = { COUNTER: 'u32', HULLS: 'false' };

async function createKernels(device: GPUDevice) {
  const { uniform, read, rw, texture, uint, uintMs } = B, half4 = B.out('rgba16float');
  const reproject = (keys: typeof uint | typeof uintMs, label: string): GPUBindGroupLayout => groupLayout(device, label, COMPUTE,
    [uniform, uniform, read, read, read, read, rw, rw, texture, keys, uint, texture, texture, B.out('rg32uint'), half4, half4, B.out('rgba8snorm'), read]);
  const layouts = {
    reproject: reproject(uint, 'trace reproject'),
    reprojectMs: reproject(uintMs, 'trace reproject ms'),
    args: groupLayout(device, 'trace args', COMPUTE, [uniform, rw]),
    rays: groupLayout(device, 'trace rays', COMPUTE, [uniform, uniform, read, read, read, read, read, texture, half4, read]),
    accumulate: groupLayout(device, 'trace accumulate', COMPUTE, [uniform, uniform, uint, texture, texture, half4, half4]),
    tiles: groupLayout(device, 'trace tiles', COMPUTE, [texture, half4]),
    sun: groupLayout(device, 'trace sun filter', COMPUTE, [uniform, uniform, uint, texture, texture, texture, texture, half4]),
    sky: groupLayout(device, 'trace sky filter', COMPUTE, [uniform, uniform, uint, texture, texture, half4]),
    compose: groupLayout(device, 'trace compose', COMPUTE, [uniform, uniform, uint, texture, texture, texture, texture, half4]),
  };
  const kernel = (name: string, layout: GPUBindGroupLayout, entryPoint = 'main', step = 0, defines = {}): Promise<GPUComputePipeline> => createKernel(device, {
    label: `${name} ${entryPoint}`, code: renderWgsl(name), entryPoint, layouts: [layout], defines, ...(step > 0 ? { constants: { STEP: step } } : {}),
  });
  const [reprojectOne, reprojectMs, args, rays, accumulate, tiles, sunPrepare, sun1, sun2, sun4, skyPool, sky1, sky2, sky4, compose] = await Promise.all([
    kernel('trace_reproject', layouts.reproject, 'main', 0, { KEY_TEXTURE: 'texture_2d<u32>', COUNTER: 'atomic<u32>' }),
    kernel('trace_reproject', layouts.reprojectMs, 'main', 0, { KEY_TEXTURE: 'texture_multisampled_2d<u32>', COUNTER: 'atomic<u32>' }),
    kernel('trace_args', layouts.args, 'main', 0, { COUNTER: 'u32' }), kernel('trace_rays', layouts.rays, 'main', 0, RAYS),
    kernel('trace_accumulate', layouts.accumulate), kernel('trace_tiles', layouts.tiles),
    kernel('trace_sun_filter', layouts.sun, 'prepare'),
    kernel('trace_sun_filter', layouts.sun, 'blur', 1), kernel('trace_sun_filter', layouts.sun, 'blur', 2), kernel('trace_sun_filter', layouts.sun, 'blur', 4),
    kernel('trace_sky_filter', layouts.sky, 'pool'),
    kernel('trace_sky_filter', layouts.sky, 'blur', 1), kernel('trace_sky_filter', layouts.sky, 'blur', 2), kernel('trace_sky_filter', layouts.sky, 'blur', 4),
    kernel('trace_compose', layouts.compose),
  ]);
  return {
    layouts, reproject: { 1: reprojectOne, 4: reprojectMs }, args, rays, accumulate, tiles,
    sunPrepare, sunBlur: [sun1, sun2, sun4], skyPool, skyBlur: [sky1, sky2, sky4], compose,
  };
}

/** Everything that exists once per resolution. */
interface Screen {
  samples: 1 | 4;
  targets: VisibilityTargets;
  keys: GPUTextureView;
  textures: GPUTexture[];
  queue: GPUBuffer;
  /** By parity: view depth and key, and the running averages. */
  guide: GPUTextureView[];
  light: GPUTextureView[];
  rays: GPUTextureView;
  tilesRaw: GPUTextureView;
  tiles: GPUTextureView;
  skyScratch: GPUTextureView;
}

interface Groups {
  reproject: GPUBindGroup;
  rays: GPUBindGroup;
  accumulate: GPUBindGroup;
  sunPrepare: GPUBindGroup;
  sunBlur: GPUBindGroup[];
  skyPool: GPUBindGroup;
  skyBlur: GPUBindGroup[];
  compose: GPUBindGroup;
}

export interface TraceInput {
  world: RenderWorld;
  /** This frame's instances and skins; both stages must have been bound to `world`. */
  insts: GPUBuffer;
  skin: Skin | null;
  targets: VisibilityTargets;
  samples: 1 | 4;
  camera: CameraFrame;
  ground: boolean;
  shadows: boolean;
  ambientOcclusion: boolean;
  /** What hullNeeds() lists is there, and so are hulls. */
  hulls: boolean;
  /** Anything else that makes earlier light worthless when it changes. */
  sun: readonly number[];
  /** Nothing has changed since the previous frame. */
  still: boolean;
}

export class TracedLighting implements VisibilitySource {
  private readonly uniforms = createTraceStruct();
  private screen: Screen | null = null;
  private groups: Groups[] | null = null;
  private tileGroup: GPUBindGroup | null = null;
  private bound: readonly unknown[] = [];
  private frameIndex = 0;
  /** Stands in for the records of hulls. */
  private readonly noHulls: GPUBuffer;
  /** What only worlds with hulls need, from the first of them on. */
  private forHulls: { rays: Kernel; prepass: Record<1 | 4, Drawing> } | null = null;
  private withHulls = false;
  /** What the previous frame was drawn with; null forgets all history. */
  private last: { camera: CameraFrame; look: string } | null = null;
  /** Rays per frame for pixels that are not scouts, as of the latest frame. */
  private budget = BUDGET;
  /** Prepass of torn cloth by sample count. Made for the first world with cloth. */
  private pieces: Record<1 | 4, Drawing> | null = null;

  private constructor(
    private readonly device: GPUDevice, private readonly layouts: SceneLayouts, private readonly frame: GPUBuffer, private readonly trace: GPUBuffer, private readonly queueInfo: GPUBuffer,
    private readonly scene: TraceScene, private readonly kernels: Kernels, private readonly argsGroup: GPUBindGroup,
    /** Prepass pipelines by sample count. */
    readonly prepass: Record<1 | 4, ScenePipelines['depth']>, private readonly short: (screen: VisibilityTargets) => void,
  ) {
    this.noHulls = device.createBuffer({ label: 'no hulls', size: 16, usage: GPUBufferUsage.STORAGE });
  }

  /** `short` is called when the memory does not suffice for the resolution. */
  static async create(device: GPUDevice, frame: GPUBuffer, layouts: SceneLayouts, short: (screen: VisibilityTargets) => void): Promise<TracedLighting> {
    const trace = device.createBuffer({ label: 'trace', size: createTraceStruct().words * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const queueInfo = device.createBuffer({
      label: 'ray queue info', size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    const [scene, kernels, single, multi] = await Promise.all([
      TraceScene.create(device, frame, trace), createKernels(device), taggedPipelines(device, layouts, 1), taggedPipelines(device, layouts, 4),
    ]);
    return new TracedLighting(device, layouts, frame, trace, queueInfo, scene, kernels, group(device, kernels.layouts.args, [trace, queueInfo]), { 1: single, 4: multi }, short);
  }

  /** For worlds with hulls: the rays that know them, and the prepass that draws them. */
  hullNeeds(samples: 1 | 4): Pending[] {
    const { device, layouts, kernels } = this;
    this.forHulls ??= {
      rays: background(device, { label: 'trace_rays hulls', code: renderWgsl('trace_rays'), layouts: [kernels.layouts.rays], defines: { ...RAYS, HULLS: 'true' } }),
      prepass: { 4: taggedHulls(device, layouts, 4), 1: taggedHulls(device, layouts, 1) },
    };
    return [this.forHulls.rays, this.forHulls.prepass[samples]];
  }
  /** Once they are there. */
  hullPrepass(samples: 1 | 4): Drawing | null { return this.forHulls?.prepass[samples] ?? null; }

  /** Whether it holds a world and a screen, that is, drew the latest frame. */
  get active(): boolean { return this.bound.length > 0; }

  /** Identical frames until the picture is finished. On a large screen the pixels have to take turns, at worst with two rays each. */
  get settleFrames(): number {
    if (!this.screen) return 0;
    const { width, height } = this.screen.targets, pixels = width * height;
    const scouts = scoutsPerBlock(pixels) / 16;
    const others = Math.min(1, this.budget / (2 * pixels * (1 - scouts)));
    return Math.ceil(SETTLED / (scouts + (1 - scouts) * others)) + LATE;
  }

  piecePrepass(samples: 1 | 4): Drawing { return (this.pieces ??= taggedPieces(this.device, this.layouts))[samples]; }

  /** What torn cloth takes besides. */
  pieceNeeds(samples: 1 | 4): Pending[] { return [this.piecePrepass(samples), this.scene.placePieces]; }

  /** Attachment for the pipelines in `prepass`. */
  get keys(): GPUTextureView { return this.screen!.keys; }

  /** Settles everything that has to be known before the frame is recorded. */
  prepare(input: TraceInput): void {
    this.bind(input);
    this.withHulls = input.hulls;
    const { camera } = input, { uniforms: out } = this;
    const look = [input.shadows, input.ambientOcclusion, input.ground, ...input.sun].join();
    const before = this.last?.look === look ? this.last.camera : null;
    const past = before ?? camera;
    this.frameIndex = (this.frameIndex + 1) >>> 0;
    this.scene.prepare(input.world, out);
    out.set('lastView', past.viewProj);
    out.set('lastEye', [...past.eye, past.near]);
    out.set('lastRight', past.right.map((x) => x * past.tanX));
    out.set('lastUp', past.up.map((x) => x * past.tanY));
    out.set('lastForward', past.forward);
    out.setU('flags', [
      (before ? 0 : TF.RESET) | (input.shadows ? TF.SUN : 0) | (input.ambientOcclusion ? TF.AO : 0) | (input.ground ? TF.GROUND : 0),
      this.frameIndex,
    ]);
    out.set('skyReach', [camera.focus * SKY_REACH]);
    out.setU('scouts', [scoutsPerBlock(input.targets.width * input.targets.height)]);
    this.budget = input.still ? STILL * BUDGET : BUDGET;
    out.set('budget', [this.budget]);
    this.device.queue.writeBuffer(this.trace, 0, out.f);
    this.last = { camera, look };
  }

  /** Records and trees. Goes after culling and skinning. */
  encodeScene(enc: GPUCommandEncoder): void {
    this.scene.encode(enc);
    // The two counters. What follows them is this frame's share, worked out in the previous one.
    enc.clearBuffer(this.queueInfo, 12, 8);
  }

  encode(pass: GPUComputePassEncoder, options: { shadows: boolean; ambientOcclusion: boolean }): void {
    const { kernels: k, screen } = this, g = this.groups![this.scene.parity]!;
    const { width, height } = screen!.targets, halfW = Math.ceil(width / 2), halfH = Math.ceil(height / 2);
    dispatch(pass, k.reproject[screen!.samples], g.reproject, width, height);
    dispatch(pass, k.args, this.argsGroup, 1, 1);
    pass.setPipeline(this.withHulls ? this.forHulls!.rays.pipeline : k.rays);
    pass.setBindGroup(0, g.rays);
    pass.dispatchWorkgroupsIndirect(this.queueInfo, 0);
    dispatch(pass, k.accumulate, g.accumulate, width, height);
    dispatch(pass, k.tiles, this.tileGroup!, Math.ceil(width / TILE), Math.ceil(height / TILE));
    if (options.shadows) {
      dispatch(pass, k.sunPrepare, g.sunPrepare, width, height);
      k.sunBlur.forEach((kernel, i) => dispatch(pass, kernel, g.sunBlur[i]!, width, height));
    }
    if (options.ambientOcclusion) {
      dispatch(pass, k.skyPool, g.skyPool, halfW, halfH);
      k.skyBlur.forEach((kernel, i) => dispatch(pass, kernel, g.skyBlur[i]!, halfW, halfH));
    }
    dispatch(pass, k.compose, g.compose, width, height);
  }

  /** Call once the frame has been submitted. */
  collect(): void { this.scene.collect(); }

  /** For tests and tooling. Word 3 of `queueInfo` is the number of pixels that sent rays; `lightLabel` names the texture of running averages. */
  get debug(): { scene: TraceScene; queueInfo: GPUBuffer; lightLabel: string } {
    return { scene: this.scene, queueInfo: this.queueInfo, lightLabel: LIGHT_LABELS[this.scene.parity] };
  }

  /** Follows replaced buffers and textures. Losing the scene or the screen also loses the history. */
  private bind(input: TraceInput): void {
    const { world, insts, skin, targets, samples } = input;
    const scene = [world.generation, world.visuals, world.springs, world.bvh?.leaves, world.bvh?.colliders, world.hulls, insts, skin?.positions];
    const key = [...scene, targets.result, samples];
    if (key.length === this.bound.length && key.every((k, i) => k === this.bound[i])) return;
    if (!scene.every((k, i) => k === this.bound[i])) this.scene.setWorld(world, insts, skin, world.hulls ?? this.noHulls);
    if (this.screen?.targets.result !== targets.result || this.screen.samples !== samples) {
      this.releaseScreen();
      this.screen = allocate(this.device, () => this.createScreen(targets, samples), () => this.short(targets));
    }
    this.groups = this.createGroups(this.screen, world.hulls ?? this.noHulls);
    this.tileGroup = group(this.device, this.kernels.layouts.tiles, [this.screen.tilesRaw, this.screen.tiles]);
    this.bound = key;
    this.last = null;
  }

  private createScreen(targets: VisibilityTargets, samples: 1 | 4): Screen {
    const { device } = this, { width, height } = targets;
    const textures: GPUTexture[] = [];
    const make = (label: string, format: GPUTextureFormat, divisor = 1): GPUTextureView => {
      const texture = device.createTexture({
        label, format, size: [Math.ceil(width / divisor), Math.ceil(height / divisor)],
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
      textures.push(texture);
      return texture.createView();
    };
    const keys = device.createTexture({
      label: 'object keys', format: KEY_FORMAT, size: [width, height], sampleCount: samples,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    textures.push(keys);
    return {
      samples, targets, keys: keys.createView(), textures,
      queue: device.createBuffer({ label: 'ray queue', size: width * height * 8, usage: GPUBufferUsage.STORAGE }),
      guide: [make('trace guide a', 'rg32uint'), make('trace guide b', 'rg32uint')],
      light: LIGHT_LABELS.map((label) => make(label, 'rgba16float')),
      rays: make('trace rays', 'rgba16float'),
      tilesRaw: make('trace tiles raw', 'rgba16float', TILE), tiles: make('trace tiles', 'rgba16float', TILE),
      skyScratch: make('trace sky', 'rgba16float', 2),
    };
  }

  /** One set per parity: what this frame writes is what the next one remembers. */
  private createGroups(s: Screen, hulls: GPUBuffer): Groups[] {
    const { device, frame, trace, queueInfo } = this, { layouts } = this.kernels;
    const { depth, normal, shadowRaw, aoRaw, result } = s.targets;
    const bind = (layout: GPUBindGroupLayout, ...rest: (GPUBuffer | GPUBindingResource)[]): GPUBindGroup => group(device, layout, [frame, trace, ...rest]);
    return this.scene.buffers.map(({ drawn, last, nodes, extraNodes }, i) => {
      const parity = i as Parity, guide = s.guide[parity]!, light = s.light[parity]!;
      // The textures of the raster source are free in this mode. `shadowRaw` first carries the reprojected history, then takes
      // turns with the ray results as the two ends of the sun filter.
      const sun = (from: GPUTextureView, to: GPUTextureView): GPUBindGroup => bind(layouts.sun, guide, normal, s.tiles, normal, from, to);
      const sky = (from: GPUTextureView, to: GPUTextureView): GPUBindGroup => bind(layouts.sky, guide, normal, from, to);
      return {
        reproject: bind(s.samples === 4 ? layouts.reprojectMs : layouts.reproject, drawn, last, nodes, extraNodes, s.queue, queueInfo,
          depth, s.keys, s.guide[1 - parity]!, s.light[1 - parity]!, s.tiles, guide, shadowRaw, s.rays, normal, hulls),
        rays: bind(layouts.rays, drawn, nodes, extraNodes, s.queue, queueInfo, depth, s.rays, hulls),
        accumulate: bind(layouts.accumulate, guide, shadowRaw, s.rays, light, s.tilesRaw),
        sunPrepare: bind(layouts.sun, guide, normal, s.tiles, s.rays, light, shadowRaw),
        sunBlur: [sun(shadowRaw, s.rays), sun(s.rays, shadowRaw), sun(shadowRaw, s.rays)],
        skyPool: sky(light, aoRaw),
        skyBlur: [sky(aoRaw, s.skyScratch), sky(s.skyScratch, aoRaw), sky(aoRaw, s.skyScratch)],
        compose: bind(layouts.compose, guide, normal, light, s.rays, s.skyScratch, result),
      };
    });
  }

  private releaseScreen(): void {
    this.screen?.textures.forEach((t) => t.destroy());
    this.screen?.queue.destroy();
    this.screen = null;
  }

  /** Frees all memory that depends on the world or the resolution, but keeps the pipelines. */
  release(): void {
    if (this.bound.length === 0) return;
    this.scene.release();
    this.releaseScreen();
    this.groups = null;
    this.bound = [];
    this.last = null;
  }

  destroy(): void {
    this.release();
    this.scene.destroy();
    this.trace.destroy();
    this.queueInfo.destroy();
    this.noHulls.destroy();
  }
}
