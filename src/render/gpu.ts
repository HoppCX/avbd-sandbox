// Small helpers for render pipelines, next to what src/gpu/kernel.ts already does for compute.

import { compileQueue, explain, type Pending } from '../gpu/compile.ts';
import { linkWgsl } from '../gpu/shader.ts';

export type Binding = Omit<GPUBindGroupLayoutEntry, 'binding' | 'visibility'>;

export const B = {
  uniform: { buffer: { type: 'uniform' } },
  read: { buffer: { type: 'read-only-storage' } },
  rw: { buffer: { type: 'storage' } },
  texture: { texture: { sampleType: 'unfilterable-float' } },
  textureArray: { texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' } },
  filtered: { texture: { sampleType: 'float' } },
  uint: { texture: { sampleType: 'uint' } },
  uintMs: { texture: { sampleType: 'uint', multisampled: true } },
  depth: { texture: { sampleType: 'depth' } },
  depthMs: { texture: { sampleType: 'depth', multisampled: true } },
  depthArray: { texture: { sampleType: 'depth', viewDimension: '2d-array' } },
  linear: { sampler: { type: 'filtering' } },
  nearest: { sampler: { type: 'non-filtering' } },
  out: (format: GPUTextureFormat): Binding => ({ storageTexture: { format, access: 'write-only' } }),
  outArray: (format: GPUTextureFormat): Binding => ({ storageTexture: { format, access: 'write-only', viewDimension: '2d-array' } }),
  drawSlot: { buffer: { type: 'uniform', hasDynamicOffset: true } },
} as const satisfies Record<string, Binding | ((format: GPUTextureFormat) => Binding)>;

export const COMPUTE = 4, VERTEX = 1, FRAGMENT = 2;

/** Binding index = position in the list. A pair overrides the visibility of one entry. */
export function groupLayout(device: GPUDevice, label: string, visibility: number, entries: readonly (Binding | readonly [Binding, number])[]): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label,
    entries: entries.map((e, binding) => ('length' in e ? { binding, visibility: e[1], ...e[0] } : { binding, visibility, ...e })),
  });
}

export function group(device: GPUDevice, layout: GPUBindGroupLayout, resources: readonly (GPUBuffer | GPUBindingResource)[]): GPUBindGroup {
  return device.createBindGroup({
    layout,
    entries: resources.map((r, binding) => ({ binding, resource: r instanceof GPUBuffer ? { buffer: r } : r })),
  });
}

/** Creates textures or buffers, and says so if the graphics memory did not suffice. What `create` returned is unusable then. */
export function allocate<T>(device: GPUDevice, create: () => T, short: () => void): T {
  device.pushErrorScope('out-of-memory');
  const made = create();
  // A lost device has no answer, and nobody who would need one.
  device.popErrorScope().then((failure) => { if (failure) short(); }, () => {});
  return made;
}

/** WGSL that becomes a module when the first pipeline made of it is compiled. */
export class Source {
  private made: GPUShaderModule | null = null;
  private code = '';

  constructor(private readonly device: GPUDevice, readonly label: string, private readonly source: string, private readonly defines: Record<string, string | number> = {}) {}

  get module(): GPUShaderModule {
    if (!this.made) {
      this.code = linkWgsl(this.source, this.defines);
      this.made = this.device.createShaderModule({ label: this.label, code: this.code });
    }
    return this.made;
  }

  explain(failure: unknown): Promise<Error> { return explain(this.module, this.label, this.code, failure); }
}

export type Drawing = Pending<GPURenderPipeline>;

/** A render pipeline, compiled in the background unless somebody calls now(). `rank`: see KernelDesc. */
export function drawing(device: GPUDevice, source: Source, describe: (module: GPUShaderModule) => GPURenderPipelineDescriptor, rank?: number): Drawing {
  return compileQueue(device).add(source.label, async () => {
    try {
      return await device.createRenderPipelineAsync(describe(source.module));
    } catch (failure) {
      throw await source.explain(failure);
    }
  }, rank);
}
