// The renderer: draws a RenderWorld straight from GPU buffers. One frame is
//
//   cull       resolve instances, cull and pick detail per view, write indirect draws; skin the surfaces
//   depth      camera prepass (reversed Z, 4x MSAA) and three shadow cascades
//   visibility linear depth + normals, key-light visibility, ambient occlusion, denoise (compute, see visibility.ts), or, instead of
//              the cascades and everything after them, rays through the physics BVH (see traced.ts)
//   lit        backdrop, ground, instances, surfaces: every pixel shaded once
//   post       bloom, tone curve, outline, dither, then the overlays at canvas resolution
//
// The pipelines are compiled in the background, except those that prepare() and render() find missing. A frame leaves out what is not there yet.
//
// Two worlds can share the picture (split.ts). Everything before `post` then runs twice, the second time in the part of the second world.

import { areCompiled, compiled, compileNow, type Pending } from '../gpu/compile.ts';
import type { GpuContext } from '../gpu/device.ts';
import { SpanTimer } from '../gpu/span-timer.ts';
import type { RenderWorld } from '../sim/types.ts';
import { packPalette, type Fit } from './color.ts';
import { VIEW_CAMERA, VIEW_CASCADE0, VIEW_HIGHLIGHT, createFrameStruct, writeFrame } from './frame.ts';
import { allocate, B, FRAGMENT, VERTEX, group, groupLayout, type Drawing } from './gpu.ts';
import { CHIPS, InstanceStage } from './instances.ts';
import { CASCADES, type CameraFrame, cameraFrame, fitCascades, internalSize } from './math.ts';
import { OverlayStage } from './overlay.ts';
import type { Call, ParticleStage } from './particles.ts';
import {
  DEPTH_FORMAT, GROUND_VERTICES, MASK_FORMAT, SCENE_FORMAT, hullPipelines, piecePipelines, scenePipelines, sceneSources, shadowPipelines,
  type HullPipelines, type PassPipelines, type PiecePipelines, type SceneLayouts, type ScenePipelines,
} from './pipelines.ts';
import { PostStage } from './post.ts';
import { SplitStage, splitParts, type Part, type Split, type Strip } from './split.ts';
import type { SplitTitles } from './split-titles.ts';
import { SurfaceStage } from './surfaces.ts';
import { THEMES } from './theme.ts';
import type { TracedLighting } from './traced.ts';
import { remainder, type Extent } from './reveal.ts';
import { ColorScale } from './scale.ts';
import { FULL_QUALITY, type FrameInput, type ViewSettings } from './types.ts';
import { RasterSource, VisibilityStage, type VisibilityTargets } from './visibility.ts';

const SHADOW_RESOLUTION = 2048;
/** Most pixels of the internal picture, whatever is asked for: 1.4 GB, or 2.5 GB with traced lighting. */
const MOST_PIXELS = 16_000_000;
/** Identical frames until the light between neighbours, which feeds on the previous picture, has settled to less than the eye can tell. */
const BOUNCES = 8;
/** Below this, a shortage of memory has other reasons than the picture. */
const FEWEST_PIXELS = 200_000;
const NOWHERE: Extent = { origin: [0, 0, 0], length: 1, radius: 1 };

interface Stages {
  instances: InstanceStage;
  surfaces: SurfaceStage;
  visibility: VisibilityStage;
  source: RasterSource;
  post: PostStage;
  overlay: OverlayStage;
  shadow: PassPipelines;
  /** By sample count. */
  scene: Record<1 | 4, ScenePipelines>;
}

/** What a frame consists of, apart from the bodies: what was asked for, less what is still being compiled. */
/** `gathers`: the light between neighbours, which traced lighting takes from the raster path. */
interface Plan { samples: 1 | 4; shadows: boolean; ambientOcclusion: boolean; gathers: boolean; bloom: boolean; springs: boolean; surfaces: boolean; pieces: boolean; hulls: boolean }

/** What only some worlds have, and is drawn with pipelines of its own: torn cloth and hulls. */
interface Extras { pieces: Drawing | null; hull: Drawing | null }

/** What a scene has besides solid bodies. */
export interface Contents { springs: boolean; surfaces: boolean; hulls?: boolean }
const contentsOf = (world: RenderWorld | null): Contents =>
  ({
    springs: world !== null && world.springs !== null && world.springCount > 0, surfaces: world !== null && world.surfaces.length > 0,
    hulls: Boolean(world?.hulls),
  });

interface Targets {
  width: number;
  height: number;
  samples: 1 | 4;
  textures: GPUTexture[];
  visibility: VisibilityTargets;
  depth: GPUTextureView;
  /** Multisampled colour, or null when rendering straight into `scene`. */
  color: GPUTextureView | null;
  scene: GPUTextureView;
  /** `scene` itself, and a copy of it with the previous scene while that fades. */
  sceneTexture: GPUTexture;
  held: GPUTexture | null;
  /** For the outline of the hovered body. Made when there is one for the first time. */
  mask: { resolved: GPUTextureView; ms: GPUTextureView | null } | null;
}

/** What is drawn of a world. */
interface Counts { visuals: number; springs: number; ground: boolean; particles: ParticleStage | null }
/** The part of the picture that belongs to the first or the second world. */
type Area = Part & { side: 0 | 1 };

/**
 * Colours that end up in `resolved`, by way of a multisampled texture if there is one. Of two worlds the first leaves its samples to the second,
 * whose pass resolves the picture of both. `covered`: the pass paints every pixel of its part, and the other part of `resolved` still holds the
 * picture before this one, which light between neighbours is taken from.
 */
function attachment(ms: GPUTextureView | null, resolved: GPUTextureView, area: Area | null, covered = false): GPURenderPassColorAttachment {
  const loadOp: GPULoadOp = area?.side === 1 || (area && covered && !ms) ? 'load' : 'clear';
  if (!ms) return { view: resolved, loadOp, storeOp: 'store' };
  return area?.side === 0 ? { view: ms, loadOp, storeOp: 'store' } : { view: ms, resolveTarget: resolved, loadOp, storeOp: 'discard' };
}

export class Renderer {
  private readonly frame = createFrameStruct();
  private readonly context: GPUCanvasContext;
  private readonly timer: SpanTimer | null;
  /** Called when the graphics memory did not suffice for the resolution. The renderer has gone on with fewer pixels by then. */
  onShortage: ((width: number, height: number) => void) | null = null;
  /** Pixels that fit into memory, as far as is known. */
  private most = MOST_PIXELS;
  private targets: Targets | null = null;
  /** Shadow cascades. Traced lighting has no use for their 50 MB. */
  private shadows: { map: GPUTexture; all: GPUTextureView; cascades: readonly GPUTextureView[] } | null = null;
  private world: RenderWorld | null = null;
  /** The second world, and what it takes to draw it. */
  private rival: RenderWorld | null = null;
  private split: SplitStage | null = null;
  private extent = NOWHERE;
  /** The scene texture holds a picture, and one of a world that has just been replaced. */
  private drawn = false;
  private leaving = false;
  /** Buffers the current bind groups refer to, to notice replacements. */
  private bound: { generation: number; buffers: readonly unknown[] } | null = null;
  private last: FrameInput | null = null;
  /** What the picture in the scene texture shows, or null when it is of no use to the next one. */
  private before: { camera: CameraFrame; look: string } | null = null;
  private traced: TracedLighting | null = null;
  private compiling: Promise<void> | null = null;
  private particles: ParticleStage | null = null;
  private compilingParticles = false;
  /** The latest frame asked for traced lighting, but its pipelines were not ready. */
  private awaitsTracing = false;
  /** What the latest frame lacks, because it was not compiled. */
  private awaited: Pending[] = [];
  /** The frame being recorded has cloths and skins in it. */
  private withSurfaces = false;
  /** For torn cloth. Made for the first world with cloth. */
  private pieces: PiecePipelines | null = null;
  /** For hulls, from the first world on that has some. */
  private hulls: HullPipelines | null = null;
  /** Compiling the traced lighting has failed. */
  private untraceable = false;
  private destroyed = false;
  private readonly scale: ColorScale;

  private constructor(
    private readonly gpu: GpuContext, private readonly canvas: HTMLCanvasElement,
    private readonly frameBuffer: GPUBuffer, private readonly palette: GPUBuffer, private readonly noMask: GPUTexture,
    private readonly frameGroup: GPUBindGroup, private readonly stages: Stages,
    private readonly layouts: SceneLayouts, private readonly format: GPUTextureFormat,
  ) {
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('The canvas has no WebGPU context.');
    this.context = context;
    context.configure({ device: gpu.device, format, alphaMode: 'opaque' });
    this.scale = new ColorScale(gpu.device);
    this.timer = gpu.timestamps ? new SpanTimer(gpu.device, 'frame time') : null;
  }

  /** A renderer with everything but the traced lighting compiled. */
  static async create(gpu: GpuContext, canvas: HTMLCanvasElement): Promise<Renderer> {
    const renderer = Renderer.open(gpu, canvas);
    await compiled(gpu.device);
    return renderer;
  }

  /** A renderer whose pipelines are still on their way. prepare() hurries those that matter. */
  static open(gpu: GpuContext, canvas: HTMLCanvasElement): Renderer {
    const { device } = gpu;
    const format = navigator.gpu.getPreferredCanvasFormat();
    const uniform = (label: string, size: number): GPUBuffer =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const frameBuffer = uniform('frame', createFrameStruct().words * 4);
    const colors = packPalette();
    const palette = uniform('palette', colors.byteLength);
    device.queue.writeBuffer(palette, 0, colors);
    const noMask = device.createTexture({ label: 'no outline', size: [1, 1], format: MASK_FORMAT, usage: GPUTextureUsage.TEXTURE_BINDING });
    const frameLayout = groupLayout(device, 'frame', VERTEX | FRAGMENT, [B.uniform]);

    const instances = InstanceStage.create(device, frameBuffer, palette), surfaces = SurfaceStage.create(device, frameBuffer, palette);
    const visibility = VisibilityStage.create(device, frameBuffer), source = RasterSource.create(device, frameBuffer);
    const layouts = {
      frame: frameLayout, instances: instances.drawLayout, hulls: instances.hullLayout, slot: instances.slotLayout, visibility: visibility.sampleLayout,
      surface: surfaces.drawLayout, sheet: surfaces.sheetLayout, pieces: surfaces.pieceLayout,
    };
    const wgsl = sceneSources(device);
    return new Renderer(gpu, canvas, frameBuffer, palette, noMask, group(device, frameLayout, [frameBuffer]), {
      instances, surfaces, visibility, source, post: PostStage.create(device, frameBuffer, format), overlay: OverlayStage.create(device, frameBuffer, format),
      shadow: shadowPipelines(device, layouts, wgsl), scene: { 1: scenePipelines(device, layouts, wgsl, 1), 4: scenePipelines(device, layouts, wgsl, 4) },
    }, layouts, format);
  }

  /** Resolves when a scene with these contents can be drawn in full. */
  prepare(view: ViewSettings, contents: Contents): Promise<void> {
    const samples = view.antialias ? 4 : 1;
    return compileNow([
      ...this.basics(samples), ...(view.shadows ? this.shadowNeeds() : []), ...(view.ambientOcclusion ? this.occlusionNeeds() : []),
      ...(contents.surfaces ? this.surfaceNeeds(samples) : []), ...(contents.springs ? this.stages.instances.springNeeds() : []),
      ...(contents.hulls ? [...this.hullNeeds(samples, view.shadows), ...(view.lighting === 'traced' && this.traced ? this.traced.hullNeeds(samples) : [])] : []),
      ...(view.bloom ? this.stages.post.bloomNeeds() : []),
    ]);
  }

  /** What the colours for load or error cover, for the legend. Null as long as it is not known. */
  get fit(): Fit | null { return this.scale.fit; }

  /** Smoothed GPU time of a frame, or null when the device cannot measure it. */
  get gpuMs(): number | null { return this.timer?.milliseconds ?? null; }

  /** The same for the latest frame measured. */
  get latestMs(): number | null { return this.timer?.latest ?? null; }

  /** For tests and tooling. `traced` is null while the raster path draws. */
  get debug(): Pick<Stages, 'instances' | 'surfaces'> & { traced: TracedLighting | null } {
    return { instances: this.stages.instances, surfaces: this.stages.surfaces, traced: this.traced?.active ? this.traced : null };
  }

  /**
   * How many frames of one and the same input it takes until the picture stops changing. Traced lighting keeps adding rays, and while
   * its pipelines are still being compiled there is no telling. A caller that saves energy may stop drawing after that many.
   */
  get settleFrames(): number {
    if (this.traced?.active) return this.traced.settleFrames;
    return this.awaitsTracing || !this.scale.settled ? Infinity : BOUNCES;
  }

  /** Pipelines still being compiled that the latest frame did without. With each that arrives the picture may change. */
  get missing(): number { return this.awaited.filter((p) => !p.compiled).length; }

  /** Compiles the traced lighting mode. Its first use does the same, and shows raster lighting until the pipelines are there. */
  prepareTracing(): Promise<void> {
    this.compiling ??= import('./traced.ts').then(({ TracedLighting }) =>
      TracedLighting.create(this.gpu.device, this.frameBuffer, this.layouts, (screen) => this.economise(screen))).then((traced) => {
      if (this.destroyed) traced.destroy(); else this.traced = traced;
    });
    return this.compiling;
  }

  /** Compiles what a second world takes. Call before setWorld() with two. */
  prepareSplit(): Promise<void> {
    this.split ??= new SplitStage(this.gpu.device, this.frame.words * 4, this.format);
    return compileNow(this.split.needs());
  }

  /** Records what the blows of a tick throw up, into the encoder of that tick, after its last pass. */
  tick(enc: GPUCommandEncoder): void {
    const { quality = FULL_QUALITY, view } = this.last ?? {};
    this.particles?.encodeTick(enc, quality.particles, THEMES[view?.theme ?? 'day'].lighting.dust);
  }

  /** Dust that a tool raises, with the next tick. */
  raise(call: Call): void { this.particles?.call(call); }

  /** Compiles dust and sparks in the background, behind everything a scene needs to be seen and to move. */
  prepareParticles(): void {
    if (this.compilingParticles) return;
    this.compilingParticles = true;
    import('./particles.ts').then(({ ParticleStage }) => ParticleStage.create(this.gpu.device, this.frameBuffer, this.layouts.frame, this.layouts.visibility)).then((stage) => {
      if (this.destroyed) return stage.destroy();
      stage.setWorld(this.world);
      this.particles = stage;
    }, (reason: unknown) => console.error('Dust and sparks are not available:', reason));
  }

  /** `extent` (reveal.ts) sets the order in which the pieces of the scene arrive. `rival` is the same scene in another state, see FrameInput.split. */
  setWorld(world: RenderWorld | null, extent: Extent = NOWHERE, rival: RenderWorld | null = null): void {
    this.world = world;
    this.rival = rival;
    if (!rival) {
      this.split?.destroy();
      this.split = null;
    }
    this.extent = extent;
    this.before = null;
    this.leaving = true;
    this.scale.reset();
    this.bound = null;
    this.particles?.setWorld(world);
    if (!world) for (const stage of [this.stages.instances, this.stages.surfaces, this.stages.overlay]) stage.setWorld(null);
  }

  /** Canvas size in device pixels. The internal resolution follows view.renderScale. */
  resize(width: number, height: number): void {
    const limit = this.gpu.device.limits.maxTextureDimension2D;
    const w = Math.min(limit, Math.max(1, Math.round(width))), h = Math.min(limit, Math.max(1, Math.round(height)));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  /** Returns false if nothing can be drawn yet. What is only partly compiled is drawn without that part; see `missing`. */
  render(asked: FrameInput): boolean {
    const { device } = this.gpu;
    const { instances, surfaces, post, overlay } = this.stages;
    this.last = asked;
    const divided = this.split && this.rival && asked.split && this.has(this.split.needs()) ? { stage: this.split, rival: this.rival, at: asked.split } : null;
    const traced = divided ? null : this.tracing(asked);
    const plan = this.plan(asked, traced);
    if (!plan) return false;
    const { shadows, ambientOcclusion, gathers, bloom } = plan;
    const input: FrameInput = { ...asked, view: { ...asked.view, antialias: plan.samples > 1, shadows, ambientOcclusion, bloom } };
    const { view } = input;
    this.bindWorld();
    const targets = this.ensureTargets(input);
    const { sun } = THEMES[view.theme].lighting;
    const camera = cameraFrame(input.camera, this.canvas.width / this.canvas.height);
    const shadowRes = SHADOW_RESOLUTION * (input.quality ?? FULL_QUALITY).shadows;
    const cascades = fitCascades(camera, sun, shadowRes);
    const enc = device.createCommandEncoder({ label: 'frame' });
    this.holdPicture(enc, targets, input.reveal);
    const look = [view.theme, view.colorMode].join(), span = this.scale.update(view.colorMode, input.time);
    const before = gathers && this.before?.look === look ? this.before.camera : null;
    // Whoever compares two worlds wants to see both.
    const moment = input.moment ?? this.world?.clock?.tick ?? 0;
    const particles = !divided && view.particles && view.colorMode === 'material' && this.particles?.active(moment) ? this.particles : null;
    const describe = (world: RenderWorld | null, part?: Part): Counts => {
      const visuals = world?.visualCount ?? 0, springs = world && plan.springs ? world.springCount : 0;
      // From below, the ground would hide everything above it.
      const groundY = world && world.groundY !== null && camera.eye[1] > world.groundY ? world.groundY : null;
      writeFrame(this.frame, input, {
        camera, cascades, size: [targets.width, targets.height], canvas: [this.canvas.width, this.canvas.height], samples: targets.samples,
        shadowRes, visualCount: visuals, springCount: springs, chipCount: particles ? CHIPS : 0, groundY, bvhLeaves: world?.bvh?.leafCount ?? 1, traced: traced !== null, extent: this.extent,
        span, held: targets.held !== null, before, ...(part ? { part } : {}),
      });
      return { visuals, springs, ground: groundY !== null, particles };
    };
    const parts = divided ? splitParts(divided.at.at, targets.width) : null;
    const counts = describe(this.world, parts?.[0]);
    device.queue.writeBuffer(this.frameBuffer, 0, this.frame.f);
    traced?.prepare({
      world: this.world!, insts: instances.insts!, skin: plan.surfaces ? surfaces.skin : null, targets: targets.visibility, samples: targets.samples,
      camera, sun, ground: counts.ground, shadows, ambientOcclusion, hulls: plan.hulls, still: input.still ?? false,
    });
    this.keepShadows(shadows && !traced ? shadowRes : 0);
    particles?.prepare(moment, input.quality?.particles ?? 1, THEMES[view.theme].lighting.dust);

    overlay.prepare(enc, input);
    // Two worlds share the scale of the first, or their colours would not mean the same.
    if (this.world) this.scale.measure(enc, this.world.bodyInfo);
    this.withSurfaces = plan.surfaces;
    this.encodeWorld(enc, input, targets, traced, plan, counts, 0, parts);
    if (divided) {
      const second = describe(divided.rival, parts![1]);
      device.queue.writeBuffer(divided.stage.frame, 0, this.frame.f);
      enc.copyBufferToBuffer(divided.stage.frame, 0, this.frameBuffer, 0, this.frameBuffer.size);
      this.encodeWorld(enc, input, targets, null, plan, second, 1, parts);
    }
    if (bloom) post.encodeBloom(enc);

    const final = enc.beginRenderPass({
      label: 'present', timestampWrites: this.timer?.end(),
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    post.present(final);
    if (divided) this.drawDivider(final, input, divided.stage, divided.at);
    else overlay.draw(final, input);
    final.end();
    this.timer?.resolve(enc);
    device.queue.submit([enc.finish()]);
    this.timer?.collect();
    traced?.collect();
    this.scale.collect();
    // Colours that stand for data must not tint each other.
    this.before = view.colorMode === 'material' ? { camera, look } : null;
    return true;
  }

  /** Everything up to the lit scene, for one world. With `parts` it covers its own part of the targets and leaves the other as it is. */
  private encodeWorld(enc: GPUCommandEncoder, input: FrameInput, targets: Targets, traced: TracedLighting | null, plan: Plan, counts: Counts, side: 0 | 1, parts: readonly Part[] | null): void {
    const { instances, surfaces, visibility, source } = this.stages;
    const scene = this.stages.scene[targets.samples];
    const area = parts && { ...parts[side]!, side };
    instances.side = surfaces.side = side;
    instances.encodeCulling(enc, counts.visuals, counts.springs, counts.particles, side === 0 ? this.timer?.begin() : undefined);
    if (this.withSurfaces) surfaces.encodeSkin(enc);
    traced?.encodeScene(enc);
    const { samples } = targets, pieces = plan.pieces ? this.pieces : null, cut = pieces?.scene[samples] ?? null;
    const hulls = plan.hulls ? this.hulls : null, stones = hulls?.scene[samples] ?? null;
    const early = traced ? { pieces: cut && traced.piecePrepass(samples), hull: stones && traced.hullPrepass(samples) } : { pieces: cut?.depth ?? null, hull: stones?.depth ?? null };
    this.encodeDepth(enc, targets, traced ? traced.prepass[samples] : scene.depth, early, counts.ground, area?.work, traced?.keys);
    this.encodeShadows(enc, { pieces: pieces?.shadow ?? null, hull: hulls?.shadow ?? null });
    visibility.encode(enc, traced, source, samples, plan);
    this.encodeLit(enc, targets, scene, { pieces: cut?.lit ?? null, hull: stones?.lit ?? null }, counts.ground, area);
    counts.particles?.encodePlaces(enc, this.shadows?.all ?? null);
    counts.particles?.draw(enc, targets.scene, targets.width, targets.height, visibility.sample);
    const outline = [...Object.values(scene.mask), ...(stones ? [stones.mask] : [])];
    if (input.highlight >= 0 && targets.mask && this.has(outline)) this.encodeMask(enc, targets, targets.mask, scene, stones?.mask ?? null, area);
  }

  /** The marks of both worlds, each on its side, and the line between them. */
  private drawDivider(pass: GPURenderPassEncoder, input: FrameInput, stage: SplitStage, split: Split): void {
    const { width, height } = this.canvas;
    splitParts(split.at, width).forEach(({ own }, side) => {
      pass.setScissorRect(own.x, 0, own.width, height);
      this.stages.overlay.draw(pass, input, side as 0 | 1);
    });
    pass.setScissorRect(0, 0, width, height);
    stage.draw(pass, split, [width, height], width / (this.canvas.clientWidth || width), input.view.theme);
  }

  /** PNG of the latest frame, with the names of two worlds in it. A WebGPU canvas can only be read in the task that drew it, so the frame is drawn again. */
  capture(titles: SplitTitles | null = null): Promise<Blob> {
    const { last } = this;
    if (!last) return Promise.reject(new Error('Nothing has been rendered yet.'));
    const drawn = this.render(last.split ? { ...last, split: { ...last.split, titles } } : last);
    this.last = last;
    if (!drawn) return Promise.reject(new Error('Nothing can be drawn yet.'));
    return new Promise((resolve, reject) => {
      this.canvas.toBlob((blob) => { if (blob) resolve(blob); else reject(new Error('The browser could not encode the image.')); }, 'image/png');
    });
  }

  /** The latest frame without what belongs to the tools, cut around the point (x, y), which is given in shares of the canvas. */
  thumbnail(width: number, height: number, x: number, y: number): Promise<ImageBitmap> | null {
    const { last, canvas } = this;
    if (!last) return null;
    this.render({ ...last, split: null, lines: [], spheres: [], highlight: -1, blade: null });
    this.last = last;
    const share = 0.92 * Math.min(canvas.width / width, canvas.height / height), w = share * width, h = share * height;
    const from = (at: number, size: number, cut: number): number => Math.max(0, Math.min(size - cut, at * size - cut / 2));
    return createImageBitmap(canvas, from(x, canvas.width, w), from(y, canvas.height, h), w, h, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
  }

  destroy(): void {
    const { instances, surfaces, visibility, post, overlay } = this.stages;
    for (const stage of [instances, surfaces, visibility, post, overlay]) stage.destroy();
    this.destroyed = true;
    this.traced?.destroy();
    this.particles?.destroy();
    this.releaseTargets();
    this.keepShadows(0);
    this.split?.destroy();
    this.timer?.destroy();
    this.scale.destroy();
    this.noMask.destroy();
    this.frameBuffer.destroy();
    this.palette.destroy();
    this.context.unconfigure();
  }

  /** Every frame. */
  private basics(samples: 1 | 4): Pending[] {
    const { instances, visibility, post, scene } = this.stages, { depth, lit } = scene[samples];
    return [...instances.needs(), depth.box, depth.mesh, depth.ground, ...visibility.needs(samples), lit.backdrop, lit.ground, lit.box, lit.mesh, ...post.needs()];
  }

  private shadowNeeds(): Pending[] { return [this.stages.shadow.box, this.stages.shadow.mesh, ...this.stages.source.shadowNeeds()]; }

  private occlusionNeeds(): Pending[] { return [...this.stages.source.occlusionNeeds(), ...this.stages.visibility.occlusionNeeds()]; }

  private surfaceNeeds(samples: 1 | 4): Pending[] {
    const { surfaces, scene, shadow } = this.stages;
    return [...surfaces.needs(), scene[samples].depth.surface, scene[samples].lit.surface, shadow.surface];
  }

  /** What draws hulls. Nothing of it exists until there are some. */
  private hullNeeds(samples: 1 | 4, shadows: boolean): Pending[] {
    this.hulls ??= hullPipelines(this.gpu.device, this.layouts);
    const { depth, lit } = this.hulls.scene[samples];
    return [depth, lit, ...(shadows ? [this.hulls.shadow] : [])];
  }

  /** Whether these can be used in this frame. If not, they are compiled next, and the frame does without. */
  private has(list: readonly Pending[]): boolean {
    if (areCompiled(list)) return true;
    this.awaited.push(...list);
    void compileNow(list).catch(() => {});
    return false;
  }

  /** Whether torn cloth can be drawn. Nobody waits for it, and nothing goes behind it in the queue. */
  private hasPieces(samples: 1 | 4, traced: boolean): boolean {
    this.pieces ??= piecePipelines(this.gpu.device, this.layouts);
    const { shadow, scene } = this.pieces, list = [
      ...this.stages.surfaces.tearNeeds(), shadow, ...Object.values(scene[samples]), ...(traced && this.traced ? this.traced.pieceNeeds(samples) : []),
    ];
    if (areCompiled(list)) return true;
    this.awaited.push(...list);
    return false;
  }

  private plan({ view, ...input }: FrameInput, traced: TracedLighting | null): Plan | null {
    this.awaited = [];
    const wanted = view.antialias ? 4 : 1, other = view.antialias ? 1 : 4;
    const samples = this.has(this.basics(wanted)) ? wanted : areCompiled(this.basics(other)) ? other : null;
    if (samples === null) return null;
    this.has(this.stages.overlay.needs({ view, ...input }));
    const contents = contentsOf(this.world);
    const surfaces = contents.surfaces && this.has(this.surfaceNeeds(samples));
    const gathers = view.ambientOcclusion && this.has(this.occlusionNeeds());
    return {
      samples, gathers, bloom: view.bloom && this.has(this.stages.post.bloomNeeds()),
      // Rays need nothing of the raster path, which is asked for once they are gone.
      shadows: view.shadows && (traced !== null || this.has(this.shadowNeeds())), ambientOcclusion: view.ambientOcclusion && (traced !== null || gathers),
      springs: contents.springs && this.has(this.stages.instances.springNeeds()), surfaces,
      pieces: surfaces && this.world!.surfaces.some((s) => s.tearSprings) && this.hasPieces(samples, traced !== null),
      hulls: contents.hulls === true && this.has([...this.hullNeeds(samples, view.shadows && !traced), ...(traced?.hullNeeds(samples) ?? [])]),
    };
  }

  /** Bind groups follow the world's generation. Buffers are compared too, so a world may also just swap two of them. */
  private bindWorld(): void {
    if (!this.world) return;
    const worlds = this.rival ? [this.world, this.rival] : [this.world];
    const generation = worlds.reduce((sum, w) => sum + w.generation, 0);
    const buffers = worlds.flatMap((w) => [w.posesPrev, w.posesCurr, w.bodies, w.visuals, w.materials, w.bodyInfo, w.springs, w.bvh?.nodes, w.joints?.buffer, w.surfaces, w.hulls]);
    if (this.bound?.generation === generation && this.bound.buffers.length === buffers.length && this.bound.buffers.every((b, i) => b === buffers[i])) return;
    for (const stage of [this.stages.instances, this.stages.surfaces, this.stages.overlay]) stage.setWorld(...worlds);
    this.bound = { generation, buffers };
  }

  /** The traced lighting when it is wanted and possible. Worlds without a BVH, like those of the solver lab, keep the shadow maps. */
  private tracing(input: FrameInput): TracedLighting | null {
    this.awaitsTracing = false;
    if (input.view.lighting !== 'traced' || !this.world?.bvh) {
      this.traced?.release();
      return null;
    }
    if (!this.traced && !this.untraceable) {
      this.awaitsTracing = true;
      // Whoever has no working pipelines keeps the raster lighting.
      this.prepareTracing().catch((reason: unknown) => {
        if (!this.untraceable) console.error('Traced lighting is not available:', reason);
        this.untraceable = true;
      });
    }
    return this.traced;
  }

  private ensureTargets(input: FrameInput): Targets {
    const { canvas, gpu: { device } } = this;
    const [width, height] = internalSize([canvas.width, canvas.height], input.view.renderScale, this.most, device.limits.maxTextureDimension2D, input.quality?.scale);
    const samples = input.view.antialias ? 4 : 1;
    if (this.targets?.width !== width || this.targets.height !== height || this.targets.samples !== samples) {
      this.releaseTargets();
      const made: Targets = allocate(device, () => this.createTargets(width, height, samples), () => this.economise(made.visibility));
      this.targets = made;
    }
    const { targets } = this;
    if (input.highlight >= 0 && !targets.mask) {
      targets.mask = {
        resolved: this.target(targets, 'outline mask', MASK_FORMAT, 1, true).createView(),
        ms: samples > 1 ? this.target(targets, 'outline mask ms', MASK_FORMAT, samples, false).createView() : null,
      };
      this.stages.post.setInputs({ outline: targets.mask.resolved });
    }
    return targets;
  }

  private createTargets(width: number, height: number, samples: 1 | 4): Targets {
    const { visibility, source, post, overlay } = this.stages, size = { width, height, textures: [] };
    const depth = this.target(size, 'depth', DEPTH_FORMAT, samples, true);
    const sceneTexture = this.target(size, 'scene', SCENE_FORMAT, 1, true);
    const scene = sceneTexture.createView();
    const targets: Targets = {
      ...size, samples, visibility: visibility.resize(width, height, depth), depth: depth.createView(), scene, mask: null, sceneTexture, held: null,
      color: samples > 1 ? this.target(size, 'scene ms', SCENE_FORMAT, samples, false).createView() : null,
    };
    source.setTargets(targets.visibility, scene);
    this.before = null;
    post.resize(width, height, scene, this.noMask.createView());
    overlay.resize(visibility.result);
    return targets;
  }

  /** A render target that lives as long as the others in `of`. */
  private target(of: Pick<Targets, 'width' | 'height' | 'textures'>, label: string, format: GPUTextureFormat, sampleCount: number, sampled: boolean): GPUTexture {
    const texture = this.gpu.device.createTexture({
      label, format, size: [of.width, of.height], sampleCount,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | (sampled ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC : 0),
    });
    of.textures.push(texture);
    return texture;
  }

  /** Keeps the last picture of the previous scene for as long as it takes to fade. */
  private holdPicture(enc: GPUCommandEncoder, targets: Targets, reveal: number): void {
    const { post } = this.stages, { width, height, sceneTexture } = targets;
    if (this.leaving && this.drawn && remainder(reveal) > 0) {
      targets.held ??= this.gpu.device.createTexture({
        label: 'previous scene', format: SCENE_FORMAT, size: [width, height], usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
      });
      enc.copyTextureToTexture({ texture: sceneTexture }, { texture: targets.held }, [width, height]);
      post.setInputs({ held: targets.held.createView() });
    } else if (targets.held && remainder(reveal) === 0) {
      targets.held.destroy();
      targets.held = null;
      post.setInputs({ held: this.noMask.createView() });
    }
    this.leaving = false;
    this.drawn = true;
  }

  private releaseTargets(): void {
    this.targets?.held?.destroy();
    this.drawn = false;
    this.targets?.textures.forEach((t) => t.destroy());
    this.targets = null;
  }

  /** The memory was not enough for the resolution of `screen`: go on with half the pixels, until the page is opened again. */
  private economise(screen: VisibilityTargets): void {
    const { targets, last } = this;
    // Several allocations for one resolution may have failed. The first message settles it.
    if (this.destroyed || targets?.visibility !== screen || targets.width * targets.height <= FEWEST_PIXELS) return;
    this.most = (targets.width * targets.height) / 2;
    this.releaseTargets();
    // Whoever saves energy may not draw again by himself.
    if (last) this.render(last);
    const { width, height } = this.targets ?? targets;
    console.warn(`Not enough graphics memory for ${targets.width} x ${targets.height} pixels. Going on with ${width} x ${height}.`);
    this.onShortage?.(width, height);
  }

  /** `resolution` in texels along each side, 0 to give the maps back. */
  private keepShadows(resolution: number): void {
    if (resolution === (this.shadows?.map.width ?? 0)) return;
    this.shadows?.map.destroy();
    this.shadows = null;
    if (resolution > 0) {
      const map = this.gpu.device.createTexture({
        label: 'shadow cascades', size: [resolution, resolution, CASCADES], format: DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.shadows = { map, all: map.createView({ dimension: '2d-array' }), cascades: Array.from({ length: CASCADES }, (_, i) => map.createView({ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 })) };
    }
    this.stages.source.setShadowMap(this.shadows?.map ?? null);
  }

  private encodeDepth(enc: GPUCommandEncoder, targets: Targets, pipelines: ScenePipelines['depth'], extras: Extras, ground: boolean, strip?: Strip, keys?: GPUTextureView): void {
    const pass = enc.beginRenderPass({
      label: 'depth', colorAttachments: keys ? [{ view: keys, loadOp: 'clear', storeOp: 'store' }] : [],
      depthStencilAttachment: { view: targets.depth, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    if (strip) pass.setScissorRect(strip.x, 0, strip.width, targets.height);
    this.drawScene(pass, VIEW_CAMERA, pipelines, extras);
    if (ground) this.drawFlat(pass, pipelines.ground, GROUND_VERTICES);
    pass.end();
  }

  private encodeShadows(enc: GPUCommandEncoder, extras: Extras): void {
    this.shadows?.cascades.forEach((view, i) => {
      const pass = enc.beginRenderPass({
        label: `cascade ${i}`, colorAttachments: [],
        depthStencilAttachment: { view, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      this.drawScene(pass, VIEW_CASCADE0 + i, this.stages.shadow, extras);
      pass.end();
    });
  }

  private encodeLit(enc: GPUCommandEncoder, targets: Targets, scene: ScenePipelines, extras: Extras, ground: boolean, area: Area | null): void {
    const pass = enc.beginRenderPass({
      label: 'lit',
      colorAttachments: [attachment(targets.color, targets.scene, area, true)],
      depthStencilAttachment: { view: targets.depth, depthReadOnly: true },
    });
    if (area) pass.setScissorRect(area.own.x, 0, area.own.width, targets.height);
    pass.setBindGroup(2, this.stages.visibility.sample);
    this.drawFlat(pass, scene.lit.backdrop, 3);
    if (ground) this.drawFlat(pass, scene.lit.ground, GROUND_VERTICES);
    this.drawScene(pass, VIEW_CAMERA, scene.lit, extras);
    pass.end();
  }

  private encodeMask(enc: GPUCommandEncoder, { height }: Targets, { resolved, ms }: NonNullable<Targets['mask']>, scene: ScenePipelines, hull: Drawing | null, area: Area | null): void {
    const pass = enc.beginRenderPass({ label: 'outline mask', colorAttachments: [attachment(ms, resolved, area)] });
    if (area) pass.setScissorRect(area.own.x, 0, area.own.width, height);
    this.stages.instances.draw(pass, VIEW_HIGHLIGHT, scene.mask, hull);
    pass.end();
  }

  private drawScene(pass: GPURenderPassEncoder, view: number, pipelines: PassPipelines, { pieces, hull }: Extras): void {
    const { instances, surfaces, visibility } = this.stages;
    instances.draw(pass, view, pipelines, hull);
    if (this.withSurfaces) surfaces.draw(pass, view, pipelines.surface, pieces, instances.slots, visibility.sample);
  }

  private drawFlat(pass: GPURenderPassEncoder, { pipeline }: Drawing, vertices: number): void {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.frameGroup);
    pass.setBindGroup(1, this.stages.instances.slots, [0]);
    pass.setBindGroup(2, this.stages.visibility.sample);
    pass.draw(vertices);
  }
}

