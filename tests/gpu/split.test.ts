import { afterEach, describe, expect, test } from 'vitest';
import { acquireDevice } from '../../src/gpu/device.ts';
import { Renderer } from '../../src/render/renderer.ts';
import { splitParts } from '../../src/render/split.ts';
import { DEFAULT_VIEW, type FrameInput, type ViewSettings } from '../../src/render/types.ts';
import type { Vec3 } from '../../src/scene/types.ts';
import type { RenderWorld } from '../../src/sim/types.ts';
import { SyntheticWorld, axisAngle } from '../../tools/render-demo/synthetic.ts';
import { deviceErrors, testCanvas, testDevice, trackMemory } from './helpers.ts';

const W = 600, H = 240;
const CAMERA = { eye: [0, 3, 6] as Vec3, target: [0, 0.8, 0] as Vec3, up: [0, 1, 0] as Vec3, fov: 0.7 };
const input = (view: Partial<ViewSettings> = {}, rest: Partial<FrameInput> = {}): FrameInput =>
  ({ camera: CAMERA, alpha: 1, time: 0, view: { ...DEFAULT_VIEW, bloom: false, ...view }, reveal: Infinity, highlight: -1, lines: [], spheres: [], ...rest });

afterEach(() => { expect(deviceErrors).toEqual([]); });

/** A few blocks, a rope and a cloth across the middle of the picture; `lean` moves everything a little. */
function scene(device: GPUDevice, lean: number): RenderWorld {
  const w = new SyntheticWorld(), m = w.material('#b05030'), n = w.material('#4060a0');
  for (let i = 0; i < 9; i++) w.box([0.3, 0.3, 0.3], i % 2 ? m : n, [(i - 4) * 0.62 + 0.4 * lean, 0.3 + 0.1 * lean * i, 0], axisAngle([0, 1, 0.2], 0.1 + lean));
  const a = w.add({ type: 'sphere', radius: 0.4 }, m, [-1.5, 1.6 - lean, 0.4]), b = w.add({ type: 'sphere', radius: 0.4 }, n, [1.5, 1.6 + 0.5 * lean, 0.4]);
  w.spring(a, b, 0.05, m);
  w.sheet(8, 6, n, (u, v) => [2.4 * (u - 0.5), 1.2 + 0.5 * v, -0.6 + lean * u]);
  return w.build(device);
}

async function rig() {
  const device = await testDevice(), { canvas, read } = testCanvas(device, W, H);
  // Timestamps would only add noise to the count of commands.
  const renderer = await Renderer.create({ ...(await acquireDevice()), device, timestamps: false }, canvas);
  return { device, renderer, read };
}

test('the parts of a picture cover it once, with a margin to work in', () => {
  expect(splitParts(0.5, 1000)).toEqual([{ own: { x: 0, width: 500 }, work: { x: 0, width: 628 } }, { own: { x: 500, width: 500 }, work: { x: 372, width: 628 } }]);
  for (const at of [0, 0.013, 0.3333, 0.9, 1]) {
    const [a, b] = splitParts(at, 777);
    expect(a.own.width + b.own.width).toBe(777);
    expect(b.own.x).toBe(a.own.width);
    for (const { own, work } of [a, b]) {
      expect(work.x).toBeGreaterThanOrEqual(0);
      expect(work.x + work.width).toBeLessThanOrEqual(777);
      if (own.width > 0) expect(work.x <= own.x && work.x + work.width >= own.x + own.width).toBe(true);
    }
  }
});

describe('two worlds in one picture', () => {
  test.each([true, false])('each side is exactly what the whole picture of that world would be (antialias %s)', async (antialias) => {
    const { device, renderer, read } = await rig();
    const left = scene(device, 0), right = scene(device, 0.25);
    const view = { antialias, overlayJoints: true };
    // The body that is outlined lies across the divider.
    const rest = { highlight: 4 };
    renderer.setWorld(left);
    renderer.render(input(view, rest));
    const a = await read();
    renderer.setWorld(right);
    renderer.render(input(view, rest));
    const b = await read();
    await renderer.prepareSplit();
    for (const at of [0.5, 0.23]) {
      // Anew, so that no light comes from the picture before.
      renderer.setWorld(left, undefined, right);
      renderer.render(input(view, { ...rest, split: { at, titles: null } }));
      const both = await read(), middle = Math.round(at * W);
      let wrong = 0, differ = 0;
      for (let y = 0; y < H; y += 2) {
        for (let x = 0; x < W; x++) {
          const p = (x < middle ? a : b)(x, y);
          if (p.some((c, i) => c !== (x < middle ? b : a)(x, y)[i])) differ++;
          // The line, its rim, and the outline, which is drawn around bodies and looks a few pixels across.
          if (Math.abs(x - middle) < 5) continue;
          if (p.some((c, i) => Math.abs(c - both(x, y)[i]!) > 1)) wrong++;
        }
      }
      expect(wrong).toBe(0);
      expect(differ).toBeGreaterThan(3000);
      const [ink] = both(middle, 5);
      expect(ink).toBeLessThan(110);
    }
    renderer.destroy();
  });

  test.each([true, false])('light from the picture before stays on its side (antialias %s)', async (antialias) => {
    const { device, renderer, read } = await rig();
    const left = scene(device, 0), right = scene(device, 0.25), view = { antialias };
    const settle = async (split: FrameInput['split']): Promise<ReturnType<typeof read>> => {
      for (let i = 0; i < 6; i++) renderer.render(input(view, { split }));
      return read();
    };
    renderer.setWorld(left);
    const a = await settle(null);
    renderer.setWorld(right);
    const b = await settle(null);
    await renderer.prepareSplit();
    renderer.setWorld(left, undefined, right);
    const both = await settle({ at: 0.5, titles: null });
    let most = 0, close = 0;
    for (let y = 0; y < H; y += 2) {
      for (let x = 0; x < W; x++) {
        const off = Math.max(...(x < W / 2 ? a : b)(x, y).map((c, i) => Math.abs(c - both(x, y)[i]!)));
        // Next to the line some of the light would have come from what is hidden there.
        if (Math.abs(x - W / 2) > 128) most = Math.max(most, off); else if (Math.abs(x - W / 2) >= 5 && off > 8) close++;
      }
    }
    expect(most).toBeLessThanOrEqual(1);
    expect(close).toBeLessThan(0.01 * 256 * (H / 2));
    renderer.destroy();
  });

  test('takes hardly any memory, gives it back, and leaves the frame of a single world as it was', async () => {
    const { device, renderer } = await rig();
    const left = scene(device, 0), right = scene(device, 0.25), memory = trackMemory(device), createEncoder = device.createCommandEncoder.bind(device);
    const passes: string[] = [];
    device.createCommandEncoder = (d) => {
      const enc = createEncoder(d), compute = enc.beginComputePass.bind(enc), render = enc.beginRenderPass.bind(enc);
      enc.beginComputePass = (p) => { passes.push(p!.label!); return compute(p); };
      enc.beginRenderPass = (p) => { passes.push(p.label!); return render(p); };
      return enc;
    };
    const frame = (split: FrameInput['split'] = null): string[] => {
      passes.length = 0;
      renderer.render(input({}, { split }));
      return [...passes];
    };
    try {
      renderer.setWorld(left);
      const alone = frame(), before = memory.bytes, count = memory.count;
      await renderer.prepareSplit();
      renderer.setWorld(left, undefined, right);
      const both = frame({ at: 0.5, titles: null });
      expect(both.length).toBeGreaterThan(1.5 * alone.length);
      expect(both.length).toBeLessThan(2 * alone.length);
      expect(memory.bytes - before).toBeLessThan(8192);
      renderer.setWorld(left);
      expect(frame()).toEqual(alone);
      expect(memory.count).toBe(count);
      expect(memory.bytes).toBe(before);
    } finally {
      memory.stop();
      device.createCommandEncoder = createEncoder;
    }
    await device.queue.onSubmittedWorkDone();
    renderer.destroy();
  });

  test('films and stills carry the names of the two sides', async () => {
    const { device, renderer, read } = await rig();
    await renderer.prepareSplit();
    renderer.setWorld(scene(device, 0), undefined, scene(device, 0));
    renderer.render(input({}, { split: { at: 0.5, titles: null } }));
    const plain = await read();
    const side = { method: 'AVBD', detail: '10 iterations', lines: ['overlap 2 mm'] };
    renderer.render(input({}, { split: { at: 0.5, titles: { sides: [side, { ...side, method: 'VBD' }], top: 10, middle: W / 2, room: 200, ink: '#000000', faint: '#000000', paper: '#ffffff' } } }));
    const titled = await read();
    const changed = (x0: number, x1: number): number => {
      let n = 0;
      for (let y = 10; y < 60; y++) for (let x = x0; x < x1; x++) if (Math.abs(plain(x, y)[0] - titled(x, y)[0]) > 40) n++;
      return n;
    };
    expect(changed(100, 290)).toBeGreaterThan(200);
    expect(changed(310, 500)).toBeGreaterThan(200);
    expect(changed(0, 80) + changed(520, 600)).toBe(0);
    renderer.destroy();
  });
});
