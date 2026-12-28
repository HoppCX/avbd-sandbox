// How much key light and how much sky reaches every pixel.
//
// The main pass knows nothing about shadow maps: it samples one screen-space texture (r = key light, g = ambient, b = view
// depth). VisibilityStage builds that texture from the depth prepass, in two halves:
//
// Next to it lies `bounce`, the light that neighbours send each other.
//
//   geometry pass  ->  VisibilitySource  ->  denoise and upsample
//
// A source fills `shadowRaw` (full resolution) and `aoRaw` (half resolution) from linear depth and normals. RasterSource does
// it with cascaded shadow maps and GTAO, and its noise repeats over 4x4 pixels, which the denoiser here averages away.
// TracedLighting (traced.ts) traces rays through the physics BVH. It has a denoiser of its own and writes `result` directly, after the
// raster source has gathered the light between neighbours.

import { kernel, type Kernel } from '../gpu/kernel.ts';
import { B, COMPUTE, FRAGMENT, group, groupLayout } from './gpu.ts';
import { renderWgsl } from './modules.ts';

/** Screen-space textures a source reads and writes. All belong to VisibilityStage and are replaced on resize. */
export interface VisibilityTargets {
  width: number;
  height: number;
  /** r32float, view depth in metres (60 km = nothing there). */
  depth: GPUTextureView;
  /** rgba8snorm, geometric world normal facing the eye. */
  normal: GPUTextureView;
  /** rgba16float, full resolution: r = key light visibility, b = view depth. */
  shadowRaw: GPUTextureView;
  /** rgba16float, half resolution: rgb = light from neighbours, a = ambient visibility. */
  aoRaw: GPUTextureView;
  /** rgba16float, full resolution: what the lit pass samples. r = key light, g = ambient, b = view depth. */
  result: GPUTextureView;
  /** rgba8unorm, full resolution: light from neighbours, see visibility.wgsl. */
  bounce: GPUTextureView;
}

export interface VisibilitySource {
  encode(pass: GPUComputePassEncoder, options: { shadows: boolean; ambientOcclusion: boolean }): void;
}

export const dispatch = (pass: GPUComputePassEncoder, kernel: GPUComputePipeline, bindGroup: GPUBindGroup, w: number, h: number, layers = 1): void => {
  pass.setPipeline(kernel);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8), layers);
};

/** Side of a block of shadow_coarse.wgsl. */
const BLOCK = 32;

/** Soft shadows from the cascades (PCSS) and ground-truth ambient occlusion. */
export class RasterSource implements VisibilitySource {
  private targets: { screen: VisibilityTargets; ao: GPUBindGroup } | null = null;
  private shadowMap: GPUTextureView | null = null;
  private coarse: { map: GPUTexture; group: GPUBindGroup } | null = null;
  private shadow: GPUBindGroup | null = null;
  private readonly nearest: GPUSampler;

  private constructor(
    private readonly device: GPUDevice, private readonly frame: GPUBuffer,
    private readonly layouts: Record<'shadow' | 'coarse' | 'ao', GPUBindGroupLayout>, private readonly kernels: Record<'shadow' | 'coarse' | 'ao', Kernel>,
  ) {
    this.nearest = device.createSampler();
  }

  static create(device: GPUDevice, frame: GPUBuffer): RasterSource {
    const layouts = {
      shadow: groupLayout(device, 'shadow', COMPUTE, [B.uniform, B.texture, B.texture, B.depthArray, B.nearest, B.textureArray, B.out('rgba16float')]),
      coarse: groupLayout(device, 'coarse shadow', COMPUTE, [B.uniform, B.depthArray, B.nearest, B.outArray('r32float')]),
      ao: groupLayout(device, 'ao', COMPUTE, [B.uniform, B.texture, B.texture, B.texture, B.out('rgba16float')]),
    };
    return new RasterSource(device, frame, layouts, {
      shadow: kernel(device, { label: 'shadow', code: renderWgsl('shadow'), layouts: [layouts.shadow] }),
      coarse: kernel(device, { label: 'coarse shadow', code: renderWgsl('shadow_coarse'), layouts: [layouts.coarse] }),
      ao: kernel(device, { label: 'ao', code: renderWgsl('ao'), layouts: [layouts.ao] }),
    });
  }

  shadowNeeds(): Kernel[] { return [this.kernels.shadow, this.kernels.coarse]; }
  occlusionNeeds(): Kernel[] { return [this.kernels.ao]; }

  /** `picture`: the colours of the previous frame. */
  setTargets(t: VisibilityTargets, picture: GPUTextureView): void {
    this.targets = { screen: t, ao: group(this.device, this.layouts.ao, [this.frame, t.depth, t.normal, picture, t.aoRaw]) };
    this.shadow = null;
  }

  /** The cascades, or null when they have been given back. */
  setShadowMap(cascades: GPUTexture | null): void {
    this.shadowMap = cascades?.createView({ dimension: '2d-array' }) ?? null;
    this.shadow = null;
    this.coarse?.map.destroy();
    this.coarse = null;
    if (!cascades || !this.shadowMap) return;
    const map = this.device.createTexture({
      label: 'coarse shadow', format: 'r32float', size: [cascades.width / BLOCK, cascades.height / BLOCK, cascades.depthOrArrayLayers],
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.coarse = { map, group: group(this.device, this.layouts.coarse, [this.frame, this.shadowMap, this.nearest, map.createView({ dimension: '2d-array' })]) };
  }

  encode(pass: GPUComputePassEncoder, options: { shadows: boolean; ambientOcclusion: boolean }): void {
    if (!this.targets) return;
    const { screen: t, ao } = this.targets, { width, height } = t;
    if (options.shadows && this.shadowMap && this.coarse) {
      const { map, group: blocks } = this.coarse;
      this.shadow ??= group(this.device, this.layouts.shadow, [this.frame, t.depth, t.normal, this.shadowMap, this.nearest, map.createView({ dimension: '2d-array' }), t.shadowRaw]);
      dispatch(pass, this.kernels.coarse.pipeline, blocks, map.width, map.height, map.depthOrArrayLayers);
      dispatch(pass, this.kernels.shadow.pipeline, this.shadow, width, height);
    }
    if (options.ambientOcclusion) dispatch(pass, this.kernels.ao.pipeline, ao, Math.ceil(width / 2), Math.ceil(height / 2));
  }
}

export class VisibilityStage {
  /** Group 2 of every lit pipeline. */
  readonly sampleLayout: GPUBindGroupLayout;
  private textures: GPUTexture[] = [];
  private bound: {
    width: number; height: number;
    geometry: GPUBindGroup; blur: GPUBindGroup; combine: GPUBindGroup; sample: GPUBindGroup; targets: VisibilityTargets;
  } | null = null;

  private constructor(
    private readonly device: GPUDevice, private readonly frame: GPUBuffer,
    private readonly layouts: { geometry: GPUBindGroupLayout; geometryMs: GPUBindGroupLayout; blur: GPUBindGroupLayout; combine: GPUBindGroupLayout },
    private readonly kernels: Record<'geometry' | 'geometryMs' | 'blur' | 'combine', Kernel>,
  ) {
    this.sampleLayout = groupLayout(device, 'visibility', FRAGMENT, [B.texture, B.texture]);
  }

  static create(device: GPUDevice, frame: GPUBuffer): VisibilityStage {
    const outputs = [B.out('r32float'), B.out('rgba8snorm')];
    const layouts = {
      geometry: groupLayout(device, 'geometry', COMPUTE, [B.uniform, B.depth, ...outputs]),
      geometryMs: groupLayout(device, 'geometry ms', COMPUTE, [B.uniform, B.depthMs, ...outputs]),
      blur: groupLayout(device, 'ao blur', COMPUTE, [B.uniform, B.texture, B.texture, B.texture, B.out('rgba16float')]),
      combine: groupLayout(device, 'visibility', COMPUTE, [B.uniform, B.texture, B.texture, B.texture, B.texture, B.out('rgba16float'), B.out('rgba8unorm')]),
    };
    const make = (name: string, layout: GPUBindGroupLayout, defines = {}, rank = 1): Kernel =>
      kernel(device, { label: name, code: renderWgsl(name), layouts: [layout], defines, rank });
    return new VisibilityStage(device, frame, layouts, {
      geometry: make('geometry_pass', layouts.geometry, { DEPTH_TEXTURE: 'texture_depth_2d' }, 3),
      geometryMs: make('geometry_pass', layouts.geometryMs, { DEPTH_TEXTURE: 'texture_depth_multisampled_2d' }),
      blur: make('ao_blur', layouts.blur), combine: make('visibility', layouts.combine),
    });
  }

  needs(samples: number): Kernel[] { return [samples > 1 ? this.kernels.geometryMs : this.kernels.geometry, this.kernels.combine]; }
  occlusionNeeds(): Kernel[] { return [this.kernels.blur]; }

  /** Bind group for lit pipelines, and the raw view for overlays. */
  get sample(): GPUBindGroup { return this.bound!.sample; }
  get result(): GPUTextureView { return this.bound!.targets.result; }

  resize(width: number, height: number, prepass: GPUTexture): VisibilityTargets {
    this.release();
    const { device, frame, layouts } = this;
    const make = (label: string, format: GPUTextureFormat, half = false): GPUTextureView => {
      const texture = device.createTexture({
        label, format, size: half ? [Math.ceil(width / 2), Math.ceil(height / 2)] : [width, height],
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.textures.push(texture);
      return texture.createView();
    };
    const targets: VisibilityTargets = {
      width, height,
      depth: make('linear depth', 'r32float'), normal: make('normals', 'rgba8snorm'),
      shadowRaw: make('raw shadow', 'rgba16float'), aoRaw: make('raw ao', 'rgba16float', true), result: make('visibility', 'rgba16float'),
      bounce: make('bounce', 'rgba8unorm'),
    };
    const { result, bounce } = targets;
    const aoSmooth = make('ao', 'rgba16float', true);
    this.bound = {
      width, height, targets,
      geometry: group(device, prepass.sampleCount > 1 ? layouts.geometryMs : layouts.geometry, [frame, prepass.createView(), targets.depth, targets.normal]),
      blur: group(device, layouts.blur, [frame, targets.aoRaw, targets.normal, targets.depth, aoSmooth]),
      combine: group(device, layouts.combine, [frame, targets.depth, targets.normal, targets.shadowRaw, aoSmooth, result, bounce]),
      sample: group(device, this.sampleLayout, [result, bounce]),
    };
    return targets;
  }

  /** `traced`: rays decide on shadows and occlusion. The light from neighbours comes from the raster source all the same. */
  encode(enc: GPUCommandEncoder, traced: VisibilitySource | null, raster: RasterSource, samples: number, options: { shadows: boolean; ambientOcclusion: boolean; gathers: boolean }): void {
    if (!this.bound) return;
    const { width, height, geometry, blur, combine } = this.bound;
    const pass = enc.beginComputePass({ label: 'visibility' });
    dispatch(pass, (samples > 1 ? this.kernels.geometryMs : this.kernels.geometry).pipeline, geometry, width, height);
    const { shadows, gathers } = options;
    raster.encode(pass, { shadows: shadows && !traced, ambientOcclusion: gathers });
    if (gathers) dispatch(pass, this.kernels.blur.pipeline, blur, Math.ceil(width / 2), Math.ceil(height / 2));
    if (gathers || !traced) dispatch(pass, this.kernels.combine.pipeline, combine, width, height);
    traced?.encode(pass, options);
    pass.end();
  }

  private release(): void {
    for (const t of this.textures) t.destroy();
    this.textures = [];
    this.bound = null;
  }

  destroy(): void { this.release(); }
}
