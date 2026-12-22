export interface GpuContext {
  adapter: GPUAdapter;
  device: GPUDevice;
  /** 'timestamp-query' granted: per-pass GPU timings are available. */
  timestamps: boolean;
  /** Human-readable adapter name for the status line, best effort. */
  adapterName: string;
}

export class WebGpuUnavailableError extends Error {
  constructor(readonly reason: 'no-api' | 'no-adapter' | 'no-device', message: string) {
    super(message);
    this.name = 'WebGpuUnavailableError';
  }
}

/** The engine is written for the portable baseline of 8 storage buffers per stage; larger buffers are requested when offered. */
export async function acquireDevice(): Promise<GpuContext> {
  if (!('gpu' in navigator) || !navigator.gpu) {
    throw new WebGpuUnavailableError('no-api', 'This browser does not expose WebGPU.');
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new WebGpuUnavailableError('no-adapter', 'No WebGPU adapter was found.');
  const timestamps = adapter.features.has('timestamp-query');
  const want: (keyof GPUSupportedLimits)[] = ['maxStorageBufferBindingSize', 'maxBufferSize'];
  const requiredLimits: Record<string, number> = {};
  for (const key of want) requiredLimits[key] = adapter.limits[key] as number;
  let device: GPUDevice;
  try {
    device = await adapter.requestDevice({
      label: 'avbd',
      requiredFeatures: timestamps ? ['timestamp-query'] : [],
      requiredLimits,
    });
  } catch (cause) {
    throw new WebGpuUnavailableError('no-device', `The WebGPU device could not be created: ${String(cause)}`);
  }
  const info = adapter.info;
  const adapterName = info?.description || [info?.vendor, info?.architecture].filter(Boolean).join(' ') || 'WebGPU';
  return { adapter, device, timestamps, adapterName };
}
