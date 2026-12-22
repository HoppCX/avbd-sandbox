import { test } from 'vitest';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { registerWgsl, wgsl } from '../../src/gpu/shader.ts';
import type { GpuContext } from '../../src/gpu/device.ts';
import '../../src/render/modules.ts';
import { DEFAULT_VIEW } from '../../src/render/types.ts';
import { Renderer } from '../../src/render/renderer.ts';
import { pile, studio } from '../../tools/render-demo/scenes.ts';
import { deviceErrors, testCanvas, testDevice } from './helpers.ts';

const W = 160, H = 100;
test.each(['sky', 'sun'])('count %s', async (kind) => {
  const device = await testDevice();
  const make = device.createTexture.bind(device);
  let rays: GPUTexture | null = null;
  device.createTexture = (d: GPUTextureDescriptor) => {
    const t = make(d.label === 'trace rays' ? { ...d, usage: d.usage | GPUTextureUsage.COPY_SRC } : d);
    if (d.label === 'trace rays') rays = t;
    return t;
  };
  const ray0 = wgsl('raycast'), main0 = wgsl('render/trace_rays');
  registerWgsl('raycast', ray0.replace('fn traceAny(', 'var<private> visitsMain: f32;\nvar<private> testsMain: f32;\nfn traceAny(')
    .replace('let node = rayNode(levelStart(leafCount, at.level) + at.index);', 'let node = rayNode(levelStart(leafCount, at.level) + at.index); visitsMain += 1.0;')
    .replace('let t = rayShape(ray.o, ray.d, c, rayPose(c.body)).w;', 'let t = rayShape(ray.o, ray.d, c, rayPose(c.body)).w; testsMain += 1.0;'));
  let main = main0.replace('fn traceAnyExtra(', 'var<private> visitsExtra: f32;\nvar<private> testsExtra: f32;\nfn traceAnyExtra(')
    .replace('let node = extraNodes[levelStart(trace.extraLeaves, at.level) + at.index];', 'let node = extraNodes[levelStart(trace.extraLeaves, at.level) + at.index]; visitsExtra += 1.0;')
    .replace('let t = rayDrawn(ray.o, ray.d, drawn[source]);', 'let t = rayDrawn(ray.o, ray.d, drawn[source]); testsExtra += 1.0;')
    .replace('textureStore(outRays, at, out);', 'textureStore(outRays, at, vec4f(visitsMain, testsMain, visitsExtra, testsExtra) / f32(skyRays));');
  if (kind === 'sun') main = main.replace('if (!blocked(Ray(o, 0.0, d, far)))', 'if (!blocked(Ray(o, 0.0, frame.sun.xyz, 1e5)))').replace('d.y < 0.0 && (o.y', 'false && (o.y');
  registerWgsl('render/trace_rays', main);
  const adapter = (await navigator.gpu.requestAdapter())!;
  const gpu: GpuContext = { adapter, device, timestamps: false, adapterName: 'test' };
  const { canvas } = testCanvas(device, W, H);
  const renderer = await Renderer.create(gpu, canvas);
  await renderer.prepareTracing();
  for (const [name, demo] of [['studio', studio()], ['pile 10k', pile(10_000)]] as const) {
    const world = demo.world.build(device);
    await world.buildTree();
    renderer.setWorld(world);
    const { target, distance, yaw, pitch, fov } = demo.camera;
    const camera = { target, up: [0, 1, 0] as [number, number, number], fov: fov ?? 0.8, eye: [target[0] + distance * Math.sin(yaw) * Math.cos(pitch), target[1] + distance * Math.sin(pitch), target[2] + distance * Math.cos(yaw) * Math.cos(pitch)] as [number, number, number] };
    for (let round = 0; round < 3; round++) {
      // Changing the look resets the history, so that every pixel sends rays again.
      const t0 = performance.now();
      renderer.render({ camera, alpha: 1, time: 0, view: { ...DEFAULT_VIEW, lighting: 'traced', shadows: false, antialias: false, theme: round % 2 ? 'night' : 'day' }, highlight: -1, lines: [], spheres: [] });
      await device.queue.onSubmittedWorkDone();
      await new Promise((r) => { setTimeout(r, 50); });
      const ms = performance.now() - t0;
      const stride = Math.ceil((W * 8) / 256) * 256;
      const buffer = device.createBuffer({ size: stride * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      const enc = device.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: rays! }, { buffer, bytesPerRow: stride }, [W, H]);
      device.queue.submit([enc.finish()]);
      const words = new Uint16Array(await readBuffer(device, buffer));
      const half = (x: number): number => { const e = (x >> 10) & 31, m = x & 1023; return (x & 0x8000 ? -1 : 1) * (e === 0 ? m * 2 ** -24 : (1 + m / 1024) * 2 ** (e - 15)); };
      const sum = [0, 0, 0, 0], top = [0, 0, 0, 0];
      let n = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const v = [0, 1, 2, 3].map((k) => half(words[y * stride / 2 + x * 4 + k]!));
        if (v[0]! < 0 || !Number.isFinite(v[0]!)) continue;
        n++;
        v.forEach((q, k) => { sum[k]! += q; top[k] = Math.max(top[k]!, q); });
      }
      const s = renderer.debug.traced!.debug.scene.debug;
      console.log(`${kind} ${name} round ${round}: pixels ${n}, mean visits main ${(sum[0]! / n).toFixed(1)} tests ${(sum[1]! / n).toFixed(1)}, extra ${(sum[2]! / n).toFixed(1)} tests ${(sum[3]! / n).toFixed(1)}; max ${top.map((t) => t.toFixed(0)).join(' ')}; items ${s.mainItems}+${s.extraItems} loose ${s.loose}; ${ms.toFixed(0)} ms`);
    }
    world.destroy();
  }
  registerWgsl('raycast', ray0); registerWgsl('render/trace_rays', main0);
  device.createTexture = make;
  renderer.destroy();
  if (deviceErrors.length) console.log(deviceErrors.join('\n'));
}, 200_000);
