import { requestGpu } from './request.ts';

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

/** Takes over the device that the head of the page has asked for, or asks for one. */
export async function acquireDevice(): Promise<GpuContext> {
  if (!('gpu' in navigator) || !navigator.gpu) {
    throw new WebGpuUnavailableError('no-api', 'This browser has no WebGPU, which the sandbox is built on.');
  }
  const early = globalThis.gpuAtStart;
  // It serves once: after a lost device there has to be a new one.
  globalThis.gpuAtStart = undefined;
  const { adapter, device, failure } = await (early ?? requestGpu());
  if (!adapter) throw new WebGpuUnavailableError('no-adapter', 'No WebGPU adapter was found.');
  if (!device) throw new WebGpuUnavailableError('no-device', `The WebGPU device could not be created: ${String(failure)}`);
  const info = adapter.info;
  const adapterName = info?.description || [info?.vendor, info?.architecture].filter(Boolean).join(' ') || 'WebGPU';
  return { adapter, device, timestamps: device.features.has('timestamp-query'), adapterName };
}
