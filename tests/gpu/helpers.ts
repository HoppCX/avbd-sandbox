import { acquireDevice } from '../../src/gpu/device.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';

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

/**
 * A canvas whose frames can be read back. Presenting a real WebGPU canvas crashes headless Chromium on SwiftShader unless it
 * is started with --use-angle=vulkan, so the tests draw into a plain texture behind the same interface.
 */
export function testCanvas(device: GPUDevice, width: number, height: number) {
  let texture: GPUTexture | null = null;
  const canvas = {
    width, height,
    getContext: () => ({
      configure() {}, unconfigure() {},
      getCurrentTexture() {
        if (texture?.width !== canvas.width || texture.height !== canvas.height) {
          texture = device.createTexture({ size: [canvas.width, canvas.height], format: navigator.gpu.getPreferredCanvasFormat(), usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        }
        return texture;
      },
    }),
  };
  const read = async (): Promise<(x: number, y: number) => [number, number, number]> => {
    const w = canvas.width, h = canvas.height, stride = Math.ceil((w * 4) / 256) * 256;
    const buffer = device.createBuffer({ size: stride * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: texture! }, { buffer, bytesPerRow: stride }, [w, h]);
    device.queue.submit([enc.finish()]);
    const bytes = new Uint8Array(await readBuffer(device, buffer));
    const swap = navigator.gpu.getPreferredCanvasFormat() === 'bgra8unorm';
    return (x, y) => { const at = y * stride + x * 4; return swap ? [bytes[at + 2]!, bytes[at + 1]!, bytes[at]!] : [bytes[at]!, bytes[at + 1]!, bytes[at + 2]!]; };
  };
  return { canvas: canvas as unknown as HTMLCanvasElement, read };
}
