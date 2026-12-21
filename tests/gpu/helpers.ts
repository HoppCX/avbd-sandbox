import { acquireDevice } from '../../src/gpu/device.ts';

let shared: Promise<GPUDevice> | undefined;

/** One device per test file. Uncaptured errors fail loudly instead of being swallowed. */
export function testDevice(): Promise<GPUDevice> {
  shared ??= acquireDevice().then(({ device }) => {
    device.addEventListener('uncapturederror', (e) => { console.error(`WebGPU: ${e.error.message}`); deviceErrors.push(e.error.message); });
    return device;
  });
  return shared;
}

export const deviceErrors: string[] = [];

export function storage(device: GPUDevice, data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer> | number, extra = 0): GPUBuffer {
  const size = typeof data === 'number' ? data : data.byteLength;
  const buffer = device.createBuffer({
    size: Math.max(16, size),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | GPUBufferUsage.INDIRECT | extra,
  });
  if (typeof data !== 'number') device.queue.writeBuffer(buffer, 0, data);
  return buffer;
}
