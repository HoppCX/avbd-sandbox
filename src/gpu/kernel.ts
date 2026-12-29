import { compileQueue, explain, type Pending } from './compile.ts';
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
  kernels: Map<string, Kernel>;
  /** By their linked code: several entry points of one file share a module, which is parsed once. */
  modules: Map<string, GPUShaderModule>;
}
const caches = new WeakMap<GPUDevice, DeviceCache>();
function cacheOf(device: GPUDevice): DeviceCache {
  let cache = caches.get(device);
  if (!cache) caches.set(device, (cache = { layouts: new Map(), layoutIds: new Map(), kernels: new Map(), modules: new Map() }));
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
  /** Some of it lies in wgsl/late, which is fetched before it is compiled. */
  late?: boolean;
  entryPoint?: string;
  layouts: readonly GPUBindGroupLayout[];
  defines?: Record<string, string | number>;
  constants?: Record<string, number>;
  /** Place in the background: lower comes first. Default 1. */
  rank?: number;
}

export type Kernel = Pending<GPUComputePipeline>;

/** A compute pipeline, compiled in the background unless somebody calls now(). The same code, constants and layouts give the same one. */
export function kernel(device: GPUDevice, desc: KernelDesc): Kernel {
  const { layoutIds, kernels } = cacheOf(device);
  const layouts = desc.layouts.map((l) => {
    let id = layoutIds.get(l);
    if (id === undefined) layoutIds.set(l, (id = layoutIds.size));
    return id;
  });
  const key = JSON.stringify([desc.entryPoint, desc.constants, layouts, desc.defines, desc.code]);
  let known = kernels.get(key);
  if (!known) kernels.set(key, (known = compileQueue(device).add(desc.label, () => compile(device, desc), desc.rank)));
  return known;
}

/** Compiles a compute pipeline right away. */
export async function createKernel(device: GPUDevice, desc: KernelDesc): Promise<GPUComputePipeline> {
  const made = kernel(device, desc);
  await made.now();
  return made.pipeline;
}

let coming: Promise<unknown> | null = null;
/**
 * The shaders that only some worlds need. Nobody waits for them who opens another one, and since compiling happens in the background anyway, a kernel
 * waits for its text there.
 */
export const lateShaders = (): Promise<unknown> => (coming ??= import('./late-shaders.ts').catch((reason: unknown) => {
  // A line that was down may be up again.
  coming = null;
  throw reason;
}));
/** A shader of wgsl/late as the `code` of a kernel that is `late`. */
export const lateWgsl = (name: string): string => `#import "${name}"\n`;

async function compile(device: GPUDevice, desc: KernelDesc): Promise<GPUComputePipeline> {
  if (desc.late) await lateShaders();
  const { label } = desc, code = linkWgsl(desc.code, desc.defines), { modules } = cacheOf(device);
  let module = modules.get(code);
  if (!module) modules.set(code, (module = device.createShaderModule({ label, code })));
  try {
    return await device.createComputePipelineAsync({
      label,
      layout: device.createPipelineLayout({ label, bindGroupLayouts: [...desc.layouts] }),
      compute: { module, entryPoint: desc.entryPoint ?? 'main', constants: desc.constants },
    });
  } catch (failure) {
    throw await explain(module, label, code, failure);
  }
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
