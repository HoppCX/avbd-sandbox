// Asks the browser for a graphics card. The build puts this file into the head of the page (tools/build/page.ts), so that adapter and device
// are on their way before the main script has arrived. It must not import anything but types.

export interface EarlyGpu { adapter: GPUAdapter | null; device: GPUDevice | null; failure?: unknown }

declare global {
  /** What the head of the page asked for. src/gpu/device.ts takes it over. */
  // oxlint-disable-next-line no-var
  var gpuAtStart: Promise<EarlyGpu> | undefined;
}

/** Never rejects. Larger buffers and timestamps are requested where they are offered; the rest is the portable baseline. */
export async function requestGpu(): Promise<EarlyGpu> {
  let adapter: GPUAdapter | null = null;
  try {
    adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return { adapter, device: null };
    const { limits, features } = adapter;
    const device = await adapter.requestDevice({
      label: 'avbd', requiredFeatures: features.has('timestamp-query') ? ['timestamp-query'] : [],
      requiredLimits: { maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize, maxBufferSize: limits.maxBufferSize },
    });
    return { adapter, device };
  } catch (failure) {
    return { adapter, device: null, failure };
  }
}
