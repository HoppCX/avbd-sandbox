// Small helpers for render pipelines, next to what src/gpu/kernel.ts already does for compute.

import { linkWgsl } from '../gpu/shader.ts';

export type Binding = Omit<GPUBindGroupLayoutEntry, 'binding' | 'visibility'>;

export const B = {
  uniform: { buffer: { type: 'uniform' } },
  read: { buffer: { type: 'read-only-storage' } },
  rw: { buffer: { type: 'storage' } },
  texture: { texture: { sampleType: 'unfilterable-float' } },
  filtered: { texture: { sampleType: 'float' } },
  uint: { texture: { sampleType: 'uint' } },
  uintMs: { texture: { sampleType: 'uint', multisampled: true } },
  depth: { texture: { sampleType: 'depth' } },
  depthMs: { texture: { sampleType: 'depth', multisampled: true } },
  depthArray: { texture: { sampleType: 'depth', viewDimension: '2d-array' } },
  linear: { sampler: { type: 'filtering' } },
  nearest: { sampler: { type: 'non-filtering' } },
  out: (format: GPUTextureFormat): Binding => ({ storageTexture: { format, access: 'write-only' } }),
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

/** Links and compiles a module; WGSL errors become exceptions that quote the line. */
export async function shader(device: GPUDevice, label: string, source: string, defines: Record<string, string | number> = {}): Promise<GPUShaderModule> {
  const code = linkWgsl(source, defines);
  const module = device.createShaderModule({ label, code });
  const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error');
  if (errors.length > 0) {
    const lines = code.split('\n');
    throw new Error(errors.map((m) => `${label}:${m.lineNum}:${m.linePos} ${m.message}\n    ${lines[m.lineNum - 1]?.trim() ?? ''}`).join('\n'));
  }
  return module;
}
