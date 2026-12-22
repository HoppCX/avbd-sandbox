// The renderer: draws a RenderWorld straight from GPU buffers. One frame is
//
//   cull       resolve instances, cull and pick detail per view, write indirect draws; skin the surfaces
//   depth      camera prepass (reversed Z, 4x MSAA) and three shadow cascades
//   visibility linear depth + normals, key-light visibility, ambient occlusion, denoise (compute, see visibility.ts), or, instead of
//              the cascades and everything after them, rays through the physics BVH (see traced.ts)
//   lit        backdrop, ground, instances, surfaces: every pixel shaded once
//   post       bloom, tone curve, outline, dither, then the overlays at canvas resolution

import type { GpuContext } from '../gpu/device.ts';
import type { RenderWorld } from '../sim/types.ts';
import { packPalette } from './color.ts';
import { VIEW_CAMERA, VIEW_CASCADE0, VIEW_HIGHLIGHT, createFrameStruct, writeFrame } from './frame.ts';
import { B, FRAGMENT, VERTEX, group, groupLayout } from './gpu.ts';
import { InstanceStage } from './instances.ts';
import { CASCADES, cameraFrame, fitCascades } from './math.ts';
import { OverlayStage } from './overlay.ts';
import {
  DEPTH_FORMAT, GROUND_VERTICES, MASK_FORMAT, SCENE_FORMAT, compileScene, scenePipelines, shadowPipelines,
  type PassPipelines, type SceneLayouts, type ScenePipelines,
} from './pipelines.ts';
import { PostStage } from './post.ts';
import { SurfaceStage } from './surfaces.ts';
import { THEMES } from './theme.ts';
import { FrameTimer } from './timer.ts';
import { TracedLighting } from './traced.ts';
import type { FrameInput } from './types.ts';
import { RasterSource, VisibilityStage, type VisibilityTargets } from './visibility.ts';

const SHADOW_RESOLUTION = 2048;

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
  maskMs: GPUTextureView | null;
  mask: GPUTextureView;
}

export class Renderer {
  private readonly frame = createFrameStruct();
  private readonly context: GPUCanvasContext;
  private readonly timer: FrameTimer | null;
  private targets: Targets | null = null;
  private world: RenderWorld | null = null;
  /** Buffers the current bind groups refer to, to notice replacements. */
  private bound: { generation: number; buffers: readonly unknown[] } | null = null;
  private last: FrameInput | null = null;
  private traced: TracedLighting | null = null;
  private compiling: Promise<void> | null = null;
  /** The latest frame asked for traced lighting, but its pipelines were not ready. */
  private awaitsTracing = false;
  /** Compiling them has failed. */
  private untraceable = false;
  private destroyed = false;

  private constructor(
    private readonly gpu: GpuContext, private readonly canvas: HTMLCanvasElement,
    private readonly frameBuffer: GPUBuffer, private readonly palette: GPUBuffer, private readonly shadowMap: GPUTexture,
    private readonly cascadeViews: readonly GPUTextureView[], private readonly frameGroup: GPUBindGroup, private readonly stages: Stages,
    private readonly layouts: SceneLayouts, format: GPUTextureFormat,
  ) {
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('The canvas has no WebGPU context.');
    this.context = context;
    context.configure({ device: gpu.device, format, alphaMode: 'opaque' });
    this.timer = gpu.timestamps ? new FrameTimer(gpu.device) : null;
  }

  static async create(gpu: GpuContext, canvas: HTMLCanvasElement): Promise<Renderer> {
    const { device } = gpu;
    const format = navigator.gpu.getPreferredCanvasFormat();
    const uniform = (label: string, size: number): GPUBuffer =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const frameBuffer = uniform('frame', createFrameStruct().words * 4);
    const colors = packPalette();
    const palette = uniform('palette', colors.byteLength);
    device.queue.writeBuffer(palette, 0, colors);
    const shadowMap = device.createTexture({
      label: 'shadow cascades', size: [SHADOW_RESOLUTION, SHADOW_RESOLUTION, CASCADES], format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const cascadeViews = Array.from({ length: CASCADES }, (_, i) => shadowMap.createView({ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 }));
    const frameLayout = groupLayout(device, 'frame', VERTEX | FRAGMENT, [B.uniform]);

    const [instances, surfaces, visibility, source, post, overlay, modules] = await Promise.all([
      InstanceStage.create(device, frameBuffer, palette),
      SurfaceStage.create(device, frameBuffer, palette),
      VisibilityStage.create(device, frameBuffer),
      RasterSource.create(device, frameBuffer, shadowMap.createView({ dimension: '2d-array' })),
      PostStage.create(device, frameBuffer, format),
      OverlayStage.create(device, frameBuffer, format),
      compileScene(device),
    ]);
    const layouts = {
      frame: frameLayout, instances: instances.drawLayout, slot: instances.slotLayout, visibility: visibility.sampleLayout,
      surface: surfaces.drawLayout, sheet: surfaces.sheetLayout,
    };
    const [shadow, single, multi] = await Promise.all([
      shadowPipelines(device, layouts, modules), scenePipelines(device, layouts, modules, 1), scenePipelines(device, layouts, modules, 4),
    ]);
    return new Renderer(gpu, canvas, frameBuffer, palette, shadowMap, cascadeViews, group(device, frameLayout, [frameBuffer]),
      { instances, surfaces, visibility, source, post, overlay, shadow, scene: { 1: single, 4: multi } }, layouts, format);
  }

  /** Smoothed GPU time of a frame, or null when the device cannot measure it. */
  get gpuMs(): number | null { return this.timer?.milliseconds ?? null; }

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
    return this.awaitsTracing ? Infinity : 2;
  }

  /** Compiles the traced lighting mode. Its first use does the same, and shows raster lighting until the pipelines are there. */
  prepareTracing(): Promise<void> {
    this.compiling ??= TracedLighting.create(this.gpu.device, this.frameBuffer, this.layouts).then((traced) => {
      if (this.destroyed) traced.destroy(); else this.traced = traced;
    });
    return this.compiling;
  }

  setWorld(world: RenderWorld | null): void {
    this.world = world;
    this.bound = null;
    if (!world) for (const stage of [this.stages.instances, this.stages.surfaces, this.stages.overlay]) stage.setWorld(null);
  }

  /** Canvas size in device pixels. The internal resolution follows view.renderScale. */
  resize(width: number, height: number): void {
    const limit = this.gpu.device.limits.maxTextureDimension2D;
    const w = Math.min(limit, Math.max(1, Math.round(width))), h = Math.min(limit, Math.max(1, Math.round(height)));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  render(input: FrameInput): void {
    const { device } = this.gpu;
    const { instances, surfaces, visibility, source, post, overlay } = this.stages;
    this.last = input;
    this.bindWorld();
    const targets = this.ensureTargets(input);
    const traced = this.tracing(input);
    const { view } = input;
    const { sun } = THEMES[view.theme].lighting;
    const camera = cameraFrame(input.camera, this.canvas.width / this.canvas.height);
    const cascades = fitCascades(camera, sun, SHADOW_RESOLUTION);
    const visualCount = this.world?.visualCount ?? 0;
    const springCount = this.world?.springs ? this.world.springCount : 0;
    // From below, the ground would hide everything above it.
    const groundY = this.world && this.world.groundY !== null && camera.eye[1] > this.world.groundY ? this.world.groundY : null;
    writeFrame(this.frame, input, {
      camera, cascades, size: [targets.width, targets.height], canvas: [this.canvas.width, this.canvas.height], samples: targets.samples,
      shadowRes: SHADOW_RESOLUTION, visualCount, springCount, groundY, bvhLeaves: this.world?.bvh?.leafCount ?? 1, traced: traced !== null,
    });
    device.queue.writeBuffer(this.frameBuffer, 0, this.frame.f);
    traced?.prepare({
      world: this.world!, insts: instances.insts!, skin: surfaces.skin, targets: targets.visibility, samples: targets.samples,
      camera, sun, ground: groundY !== null, shadows: view.shadows, ambientOcclusion: view.ambientOcclusion,
    });

    const enc = device.createCommandEncoder({ label: 'frame' });
    overlay.prepare(enc, input);
    instances.encodeCulling(enc, visualCount, springCount, this.timer?.begin());
    surfaces.encodeSkin(enc);
    traced?.encodeScene(enc);
    const scene = this.stages.scene[targets.samples];
    this.encodeDepth(enc, targets, traced ? traced.prepass[targets.samples] : scene.depth, groundY !== null, traced?.keys);
    if (view.shadows && !traced) this.encodeShadows(enc);
    visibility.encode(enc, traced ?? source, targets.samples, { shadows: view.shadows, ambientOcclusion: view.ambientOcclusion });
    this.encodeLit(enc, targets, scene, groundY !== null);
    if (input.highlight >= 0) this.encodeMask(enc, targets, scene);
    if (view.bloom) post.encodeBloom(enc);

    const final = enc.beginRenderPass({
      label: 'present', timestampWrites: this.timer?.end(),
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    post.present(final);
    overlay.draw(final, input);
    final.end();
    this.timer?.resolve(enc);
    device.queue.submit([enc.finish()]);
    this.timer?.collect();
    traced?.collect();
  }

  /** PNG of the latest frame. A WebGPU canvas can only be read in the task that drew it, so the frame is drawn again. */
  capture(): Promise<Blob> {
    if (!this.last) return Promise.reject(new Error('Nothing has been rendered yet.'));
    this.render(this.last);
    return new Promise((resolve, reject) => {
      this.canvas.toBlob((blob) => { if (blob) resolve(blob); else reject(new Error('The browser could not encode the image.')); }, 'image/png');
    });
  }

  destroy(): void {
    const { instances, surfaces, visibility, post, overlay } = this.stages;
    for (const stage of [instances, surfaces, visibility, post, overlay]) stage.destroy();
    this.destroyed = true;
    this.traced?.destroy();
    this.targets?.textures.forEach((t) => t.destroy());
    this.targets = null;
    this.timer?.destroy();
    this.shadowMap.destroy();
    this.frameBuffer.destroy();
    this.palette.destroy();
    this.context.unconfigure();
  }

  /** Bind groups follow the world's generation. Buffers are compared too, so a world may also just swap two of them. */
  private bindWorld(): void {
    const w = this.world;
    if (!w) return;
    const buffers = [w.posesPrev, w.posesCurr, w.bodies, w.visuals, w.materials, w.bodyInfo, w.springs, w.bvh?.nodes, w.joints?.buffer, w.surfaces];
    if (this.bound?.generation === w.generation && this.bound.buffers.every((b, i) => b === buffers[i])) return;
    this.stages.instances.setWorld(w);
    this.stages.surfaces.setWorld(w);
    this.stages.overlay.setWorld(w);
    this.bound = { generation: w.generation, buffers };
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
    const scale = Math.min(2, Math.max(0.25, input.view.renderScale));
    const limit = this.gpu.device.limits.maxTextureDimension2D;
    const width = Math.min(limit, Math.max(2, Math.round(this.canvas.width * scale)));
    const height = Math.min(limit, Math.max(2, Math.round(this.canvas.height * scale)));
    const samples = input.view.antialias ? 4 : 1;
    if (this.targets?.width === width && this.targets.height === height && this.targets.samples === samples) return this.targets;
    this.targets?.textures.forEach((t) => t.destroy());

    const { device } = this.gpu;
    const textures: GPUTexture[] = [];
    const make = (label: string, format: GPUTextureFormat, sampleCount: number, sampled: boolean): GPUTexture => {
      const texture = device.createTexture({
        label, format, size: [width, height], sampleCount,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | (sampled ? GPUTextureUsage.TEXTURE_BINDING : 0),
      });
      textures.push(texture);
      return texture;
    };
    const depth = make('depth', DEPTH_FORMAT, samples, true);
    const scene = make('scene', SCENE_FORMAT, 1, true).createView();
    const mask = make('outline mask', MASK_FORMAT, 1, true).createView();
    const visibility = this.stages.visibility.resize(width, height, depth);
    this.targets = {
      width, height, samples, textures, visibility, depth: depth.createView(), scene, mask,
      color: samples > 1 ? make('scene ms', SCENE_FORMAT, samples, false).createView() : null,
      maskMs: samples > 1 ? make('outline mask ms', MASK_FORMAT, samples, false).createView() : null,
    };
    this.stages.source.setTargets(visibility);
    this.stages.post.resize(width, height, scene, mask);
    this.stages.overlay.resize(this.stages.visibility.result);
    return this.targets;
  }

  private encodeDepth(enc: GPUCommandEncoder, targets: Targets, pipelines: ScenePipelines['depth'], ground: boolean, keys?: GPUTextureView): void {
    const pass = enc.beginRenderPass({
      label: 'depth', colorAttachments: keys ? [{ view: keys, loadOp: 'clear', storeOp: 'store' }] : [],
      depthStencilAttachment: { view: targets.depth, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    this.drawScene(pass, VIEW_CAMERA, pipelines);
    if (ground) this.drawFlat(pass, pipelines.ground, GROUND_VERTICES);
    pass.end();
  }

  private encodeShadows(enc: GPUCommandEncoder): void {
    this.cascadeViews.forEach((view, i) => {
      const pass = enc.beginRenderPass({
        label: `cascade ${i}`, colorAttachments: [],
        depthStencilAttachment: { view, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      this.drawScene(pass, VIEW_CASCADE0 + i, this.stages.shadow);
      pass.end();
    });
  }

  private encodeLit(enc: GPUCommandEncoder, targets: Targets, scene: ScenePipelines, ground: boolean): void {
    const pass = enc.beginRenderPass({
      label: 'lit',
      colorAttachments: [targets.color
        ? { view: targets.color, resolveTarget: targets.scene, loadOp: 'clear', storeOp: 'discard' }
        : { view: targets.scene, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: targets.depth, depthReadOnly: true },
    });
    pass.setBindGroup(2, this.stages.visibility.sample);
    this.drawFlat(pass, scene.lit.backdrop, 3);
    if (ground) this.drawFlat(pass, scene.lit.ground, GROUND_VERTICES);
    this.drawScene(pass, VIEW_CAMERA, scene.lit);
    pass.end();
  }

  private encodeMask(enc: GPUCommandEncoder, targets: Targets, scene: ScenePipelines): void {
    const pass = enc.beginRenderPass({
      label: 'outline mask',
      colorAttachments: [targets.maskMs
        ? { view: targets.maskMs, resolveTarget: targets.mask, loadOp: 'clear', storeOp: 'discard' }
        : { view: targets.mask, loadOp: 'clear', storeOp: 'store' }],
    });
    this.stages.instances.draw(pass, VIEW_HIGHLIGHT, scene.mask);
    pass.end();
  }

  private drawScene(pass: GPURenderPassEncoder, view: number, pipelines: PassPipelines): void {
    const { instances, surfaces, visibility } = this.stages;
    instances.draw(pass, view, pipelines);
    surfaces.draw(pass, view, pipelines.surface, instances.slots, visibility.sample);
  }

  private drawFlat(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline, vertices: number): void {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.frameGroup);
    pass.setBindGroup(1, this.stages.instances.slots, [0]);
    pass.setBindGroup(2, this.stages.visibility.sample);
    pass.draw(vertices);
  }
}

