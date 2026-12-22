import { linkWgsl } from './shader.ts';

export type BindingKind = 'uniform' | 'uniform-dynamic' | 'read' | 'rw';

const visibility = 4; // GPUShaderStage.COMPUTE

/**
 * Layouts and pipelines live as long as their device. A world is rebuilt whenever a scene loads or a buffer has to grow, and
 * compiling some fifty kernels each time would take longer than everything else together.
 */
interface DeviceCache {
  layouts: Map<string, GPUBindGroupLayout>;
  layoutIds: Map<GPUBindGroupLayout, number>;
  pipelines: Map<string, Promise<GPUComputePipeline>>;
}
const caches = new WeakMap<GPUDevice, DeviceCache>();
function cacheOf(device: GPUDevice): DeviceCache {
  let cache = caches.get(device);
  if (!cache) caches.set(device, (cache = { layouts: new Map(), layoutIds: new Map(), pipelines: new Map() }));
  return cache;
}

/** A bind group layout declared next to the WGSL that uses it. Binding index = position in the list. */
export function computeLayout(device: GPUDevice, label: string, kinds: readonly BindingKind[]): GPUBindGroupLayout {
  const { layouts } = cacheOf(device);
  const key = kinds.join();
  let layout = layouts.get(key);
  if (!layout) layouts.set(key, (layout = makeLayout(device, label, kinds)));
  return layout;
}

function makeLayout(device: GPUDevice, label: string, kinds: readonly BindingKind[]): GPUBindGroupLayout {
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

/** Compiles a compute pipeline, or returns the one compiled earlier from the same code, constants and layouts. */
export function createKernel(device: GPUDevice, desc: KernelDesc): Promise<GPUComputePipeline> {
  const { layoutIds, pipelines } = cacheOf(device);
  const code = linkWgsl(desc.code, desc.defines);
  const layouts = desc.layouts.map((l) => {
    let id = layoutIds.get(l);
    if (id === undefined) layoutIds.set(l, (id = layoutIds.size));
    return id;
  });
  const key = JSON.stringify([desc.entryPoint, desc.constants, layouts, code]);
  let pipeline = pipelines.get(key);
  if (!pipeline) pipelines.set(key, (pipeline = compile(device, desc, code)));
  return pipeline;
}

/** Turns WGSL errors into exceptions that quote the offending line. */
async function compile(device: GPUDevice, desc: KernelDesc, code: string): Promise<GPUComputePipeline> {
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
