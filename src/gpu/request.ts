// Asks the browser for a graphics card. The build puts this file into the head of the page (tools/build/page.ts), so that adapter and device
// are on their way before the main script has arrived. It must not import anything but types.

export interface EarlyGpu { adapter: GPUAdapter | null; device: GPUDevice | null; failure?: unknown }

declare global {
  /** What the head of the page asked for. src/gpu/device.ts takes it over. */
  // oxlint-disable-next-line no-var
  var gpuAtStart: Promise<EarlyGpu> | undefined;
}

/** What is asked for where it is offered: larger buffers, and timestamps. The rest is the portable baseline. */
const wishes = ({ limits, features }: GPUAdapter): GPUDeviceDescriptor => ({
  requiredFeatures: features.has('timestamp-query') ? ['timestamp-query'] : [],
  requiredLimits: { maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize, maxBufferSize: limits.maxBufferSize },
});

/** Never rejects. Not every driver gives what it promises, so there is a second attempt without any wishes, and with a new adapter: it gives one device. */
export async function requestGpu(): Promise<EarlyGpu> {
  let result: EarlyGpu = { adapter: null, device: null };
  for (const modest of [false, true]) {
    try {
      const adapter = await navigator.gpu.requestAdapter(modest ? {} : { powerPreference: 'high-performance' });
      if (!adapter) continue;
      result = { adapter, device: null };
      return { adapter, device: await adapter.requestDevice({ label: 'avbd', ...(modest ? {} : wishes(adapter)) }) };
    } catch (failure) {
      result = { ...result, failure };
    }
  }
  return result;
}
