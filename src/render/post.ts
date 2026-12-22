// Bloom chain and the final full-screen pass.

import { createKernel } from '../gpu/kernel.ts';
import { B, COMPUTE, FRAGMENT, group, groupLayout, shader, VERTEX } from './gpu.ts';
import { renderWgsl } from './modules.ts';

const LEVELS = 5;

export class PostStage {
  private readonly bilinear: GPUSampler;
  private textures: GPUTexture[] = [];
  private bound: { sizes: [number, number][]; down: GPUBindGroup[]; up: GPUBindGroup[]; scene: GPUTextureView; glare: GPUTextureView; present: GPUBindGroup } | null = null;

  private constructor(
    private readonly device: GPUDevice, private readonly frame: GPUBuffer,
    private readonly layouts: { bloom: GPUBindGroupLayout; present: GPUBindGroupLayout },
    private readonly kernels: { extract: GPUComputePipeline; down: GPUComputePipeline; up: GPUComputePipeline },
    private readonly pipeline: GPURenderPipeline,
  ) {
    this.bilinear = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  }

  static async create(device: GPUDevice, frame: GPUBuffer, format: GPUTextureFormat): Promise<PostStage> {
    const layouts = {
      bloom: groupLayout(device, 'bloom', COMPUTE, [B.uniform, B.linear, B.filtered, B.filtered, B.out('rgba16float')]),
      present: groupLayout(device, 'present', FRAGMENT, [[B.uniform, VERTEX | FRAGMENT], B.linear, B.filtered, B.filtered, B.filtered]),
    };
    const kernel = (entryPoint: string): Promise<GPUComputePipeline> =>
      createKernel(device, { label: `bloom ${entryPoint}`, code: renderWgsl('bloom'), entryPoint, layouts: [layouts.bloom] });
    const module = await shader(device, 'post', renderWgsl('post'));
    const [extract, down, up, pipeline] = await Promise.all([
      kernel('extract'), kernel('down'), kernel('up'),
      device.createRenderPipelineAsync({
        label: 'present',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.present] }),
        vertex: { module, entryPoint: 'full' },
        fragment: { module, entryPoint: 'main', targets: [{ format }] },
      }),
    ]);
    return new PostStage(device, frame, layouts, { extract, down, up }, pipeline);
  }

  resize(width: number, height: number, scene: GPUTextureView, outline: GPUTextureView): void {
    this.release();
    const { device, frame, bilinear, layouts } = this;
    const sizes: [number, number][] = [];
    for (let i = 1; i <= LEVELS; i++) sizes.push([Math.max(1, width >> i), Math.max(1, height >> i)]);
    const chain = (label: string, count: number): GPUTextureView[] => sizes.slice(0, count).map((size) => {
      const texture = device.createTexture({ label, size, format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
      this.textures.push(texture);
      return texture.createView();
    });
    const down = chain('bloom down', LEVELS), up = chain('bloom up', LEVELS - 1);
    const step = (fine: GPUTextureView, coarse: GPUTextureView, out: GPUTextureView): GPUBindGroup =>
      group(device, layouts.bloom, [frame, bilinear, fine, coarse, out]);
    this.bound = {
      sizes,
      // The downsampling entry points ignore the second input, so any texture not being written will do.
      down: down.map((out, i) => step(i === 0 ? scene : down[i - 1]!, scene, out)),
      up: up.map((out, i) => step(down[i]!, i === LEVELS - 2 ? down[i + 1]! : up[i + 1]!, out)),
      scene, glare: up[0]!, present: group(device, layouts.present, [frame, bilinear, scene, up[0]!, outline]),
    };
  }

  setOutline(outline: GPUTextureView): void {
    const { bound, device, layouts, frame, bilinear } = this;
    if (bound) bound.present = group(device, layouts.present, [frame, bilinear, bound.scene, bound.glare, outline]);
  }

  encodeBloom(enc: GPUCommandEncoder): void {
    if (!this.bound) return;
    const { sizes, down, up } = this.bound;
    const pass = enc.beginComputePass({ label: 'bloom' });
    const run = (kernel: GPUComputePipeline, bindGroup: GPUBindGroup, level: number): void => {
      const [w, h] = sizes[level]!;
      pass.setPipeline(kernel);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    };
    down.forEach((g, i) => run(i === 0 ? this.kernels.extract : this.kernels.down, g, i));
    for (let i = up.length - 1; i >= 0; i--) run(this.kernels.up, up[i]!, i);
    pass.end();
  }

  present(pass: GPURenderPassEncoder): void {
    if (!this.bound) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bound.present);
    pass.draw(3);
  }

  private release(): void {
    for (const t of this.textures) t.destroy();
    this.textures = [];
    this.bound = null;
  }

  destroy(): void { this.release(); }
}
