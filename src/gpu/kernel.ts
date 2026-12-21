import { linkWgsl } from './shader.ts';

export type BindingKind = 'uniform' | 'uniform-dynamic' | 'read' | 'rw';

const visibility = 4; // GPUShaderStage.COMPUTE

/** A bind group layout declared next to the WGSL that uses it. Binding index = position in the list. */
export function computeLayout(device: GPUDevice, label: string, kinds: readonly BindingKind[]): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label,
    entries: kinds.map((kind, binding) => ({
      binding,
      visibility,
      buffer: {
        type: kind === 'read' ? 'read-only-storage' : kind === 'rw' ? 'storage' : 'uniform',
        hasDynamicOffset: kind === 'uniform-dynamic',
      },
    })),
  });
}

export function bind(device: GPUDevice, layout: GPUBindGroupLayout, resources: readonly (GPUBuffer | GPUBufferBinding)[], label?: string): GPUBindGroup {
  return device.createBindGroup({
    label,
    layout,
    entries: resources.map((r, binding) => ({ binding, resource: 'buffer' in r ? r : { buffer: r } })),
  });
}

export interface KernelDesc {
  label: string;
  /** WGSL with #import lines. */
  code: string;
  entryPoint?: string;
  layouts: readonly GPUBindGroupLayout[];
  defines?: Record<string, string | number>;
  constants?: Record<string, number>;
}

/** Compiles a compute pipeline and turns WGSL errors into exceptions that quote the offending line. */
export async function createKernel(device: GPUDevice, desc: KernelDesc): Promise<GPUComputePipeline> {
  const code = linkWgsl(desc.code, desc.defines);
  const module = device.createShaderModule({ label: desc.label, code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  if (errors.length > 0) {
    const lines = code.split('\n');
    const text = errors.map((m) => `${desc.label}:${m.lineNum}:${m.linePos} ${m.message}\n    ${lines[m.lineNum - 1]?.trim() ?? ''}`).join('\n');
    throw new Error(`WGSL compilation failed\n${text}`);
  }
  return device.createComputePipelineAsync({
    label: desc.label,
    layout: device.createPipelineLayout({ label: desc.label, bindGroupLayouts: [...desc.layouts] }),
    compute: { module, entryPoint: desc.entryPoint ?? 'main', constants: desc.constants },
  });
}

/** Test and tooling helper: copies a buffer range back to the CPU. Never call it from the frame loop. */
export async function readBuffer(device: GPUDevice, src: GPUBuffer, offset = 0, size = src.size - offset): Promise<ArrayBuffer> {
  const staging = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(src, offset, staging, 0, size);
  device.queue.submit([enc.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const out = staging.getMappedRange().slice(0);
  staging.destroy();
  return out;
}
