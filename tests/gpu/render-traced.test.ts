import { afterEach, describe, expect, test } from 'vitest';
import type { GpuContext } from '../../src/gpu/device.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { BF } from '../../src/gpu/layout.ts';
import { add, cameraFrame, normalize, scale, sub, transformPoint } from '../../src/render/math.ts';
import { Renderer } from '../../src/render/renderer.ts';
import { THEMES } from '../../src/render/theme.ts';
import { DEFAULT_VIEW, type CameraState, type FrameInput, type ViewSettings } from '../../src/render/types.ts';
import type { Quat, Vec3 } from '../../src/scene/types.ts';
import { SyntheticWorld, axisAngle, type SyntheticRenderWorld } from '../../tools/render-demo/synthetic.ts';
import { deviceErrors, testCanvas, testDevice } from './helpers.ts';

const W = 160, H = 100;
const { sun, sunTan } = THEMES.day.lighting;
/** Looks straight down from 5 m, so that a pixel is about 3 cm and shadows on the ground can be measured. */
const ABOVE: CameraState = { eye: [0, 5, 0], target: [0, 0, 0], up: [0, 0, -1], fov: 0.6 };

afterEach(() => { expect(deviceErrors).toEqual([]); });

/** One renderer for all tests, whose textures can be read back by label. */
let shared: Promise<Rig> | undefined;
interface Rig { device: GPUDevice; renderer: Renderer; textures: Map<string, GPUTexture>; live: Set<GPUTexture | GPUBuffer> }
function rig(): Promise<Rig> {
  return (shared ??= (async () => {
    const device = await testDevice();
    const textures = new Map<string, GPUTexture>(), live = new Set<GPUTexture | GPUBuffer>();
    const watch = <T extends GPUTexture | GPUBuffer>(made: T): T => {
      live.add(made);
      const destroy = made.destroy.bind(made);
      made.destroy = () => { live.delete(made); return destroy(); };
      return made;
    };
    const makeTexture = device.createTexture.bind(device), makeBuffer = device.createBuffer.bind(device);
    device.createTexture = (d) => {
      const readable = d.format === 'rgba16float' && (d.sampleCount ?? 1) === 1;
      const texture = watch(makeTexture(readable ? { ...d, usage: d.usage | GPUTextureUsage.COPY_SRC } : d));
      if (d.label) textures.set(d.label, texture);
      return texture;
    };
    device.createBuffer = (d) => watch(makeBuffer(d));
    const adapter = (await navigator.gpu.requestAdapter())!;
    const gpu: GpuContext = { adapter, device, timestamps: false, adapterName: 'test' };
    const renderer = await Renderer.create(gpu, testCanvas(device, W, H).canvas);
    await renderer.prepareTracing();
    return { device, renderer, textures, live };
  })());
}

const input = (camera: CameraState, view: Partial<ViewSettings> = {}, rest: Partial<FrameInput> = {}): FrameInput =>
  ({ camera, alpha: 1, time: 0, view: { ...DEFAULT_VIEW, lighting: 'traced', bloom: false, ...view }, highlight: -1, lines: [], spheres: [], ...rest });

const half = (x: number): number => {
  const e = (x >> 10) & 31, m = (x & 1023) / 1024;
  return (x & 0x8000 ? -1 : 1) * (e === 0 ? m * 2 ** -14 : (1 + m) * 2 ** (e - 15));
};

/** Key light and ambient visibility at world points, as the lit shaders will read them. */
async function visibility(r: Rig, camera: CameraState): Promise<(p: Vec3) => { sun: number; sky: number }> {
  const texture = r.textures.get('visibility')!, { width, height } = texture, stride = Math.ceil((width * 8) / 256) * 256;
  const buffer = r.device.createBuffer({ size: stride * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  const enc = r.device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: stride }, [width, height]);
  r.device.queue.submit([enc.finish()]);
  const words = new Uint16Array(await readBuffer(r.device, buffer));
  buffer.destroy();
  const matrix = cameraFrame(camera, W / H).viewProj;
  return (p) => {
    const c = transformPoint(matrix, p);
    const x = Math.floor((c[0] / c[3] * 0.5 + 0.5) * width), y = Math.floor((0.5 - c[1] / c[3] * 0.5) * height);
    if (x < 0 || y < 0 || x >= width || y >= height) throw new Error(`${p.join()} is not in view`);
    const at = (y * stride) / 2 + x * 4;
    return { sun: half(words[at]!), sky: half(words[at + 1]!) };
  };
}

async function show(r: Rig, source: SyntheticWorld): Promise<SyntheticRenderWorld> {
  const world = source.build(r.device);
  await world.buildTree();
  r.renderer.setWorld(world);
  return world;
}

/** Draws until the averages have settled. */
async function settle(r: Rig, frame: FrameInput, frames = 80): Promise<void> {
  for (let i = 0; i < frames; i++) r.renderer.render(frame);
  await r.device.queue.onSubmittedWorkDone();
}

describe('traced lighting', () => {
  test('dbg', async () => {
    const r = await rig();
    const w = new SyntheticWorld(), m = w.material('#dddddd');
    w.box([0.5, 0.5, 0.5], m, [0, 0.5, 0]);
    await show(r, w);
    await settle(r, input(ABOVE));
    const at = await visibility(r, ABOVE);
    for (const x of [0.52, 0.6, 0.7, 0.8, 1, 1.2, 1.5, 2]) console.log(x, JSON.stringify(at([-x, 0, 0])), JSON.stringify(at([x, 0, 0])));
  });
});
void add; void normalize; void scale; void sub; void sun; void sunTan; void axisAngle; void BF; type _ = Quat;
