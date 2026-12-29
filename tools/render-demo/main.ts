// Development page: the renderer on synthetic data, no solver. Everything is set by the query string, for example
//   ?scene=studio&theme=night&mode=solver-color&overlays=contacts,joints,bvh&yaw=0.4&pitch=0.3&distance=8&still=1&scale=1&aa=0
// ?lighting=traced traces rays through a real broadphase tree. With still=1, frames=N draws N frames before the picture is taken, and
// move=1 advances the animation by 1/60 s in each of them.
// Drag to orbit, wheel to zoom. `window.shoot()` returns the current frame as a data URL for tools/render-demo/shoot.mjs.

import { compiled } from '../../src/gpu/compile.ts';
import { acquireDevice } from '../../src/gpu/device.ts';
import { THEMES } from '../../src/render/index.ts';
import { Renderer } from '../../src/render/renderer.ts';
import { DEFAULT_VIEW, type CameraState, type ColorMode, type FrameInput, type Lighting, type ThemeName } from '../../src/render/types.ts';
import { fabrics, motion, pile, shadows, stones, studio } from './scenes.ts';
import { hex } from './synthetic.ts';

declare global {
  interface Window { shoot?: () => Promise<string>; failed?: string }
}

const query = new URLSearchParams(location.search);
const text = (key: string, fallback: string): string => query.get(key) ?? fallback;
const number = (key: string, fallback: number): number => (query.has(key) ? Number(query.get(key)) : fallback);
const on = (key: string): boolean => query.get(key) !== '0';

async function start(): Promise<void> {
  const canvas = document.querySelector('canvas')!, hud = document.querySelector<HTMLElement>('#hud')!;
  const gpu = await acquireDevice();
  gpu.device.addEventListener('uncapturederror', (e) => { window.failed = e.error.message; console.error(e.error.message); });
  void gpu.device.lost.then((info) => { window.failed = `Device lost (${info.reason}): ${info.message}`; console.error(window.failed); });
  const name = text('scene', 'studio');
  const demo = name === 'pile' ? pile(number('count', 100_000)) : name === 'shadows' ? shadows() : name === 'motion' ? motion() : name === 'fabrics' ? fabrics() : name === 'stones' ? stones() : studio();
  // Bare plaster shows light and nothing else.
  if (query.get('clay') === '1') demo.world.materials.forEach((_, i, all) => { all[i] = { color: hex('#d9d5cc'), roughness: 0.9 }; });
  const world = demo.world.build(gpu.device);
  const renderer = await Renderer.create(gpu, canvas);
  const lighting = text('lighting', 'raster') as Lighting;
  if (lighting === 'traced') await Promise.all([world.buildTree('cylinder'), renderer.prepareTracing()]);
  await renderer.prepare({ ...DEFAULT_VIEW, lighting, antialias: on('aa') }, { springs: true, surfaces: true, hulls: world.hulls !== null });
  renderer.setWorld(world);

  const cam = {
    target: [number('tx', demo.camera.target[0]), number('ty', demo.camera.target[1]), number('tz', demo.camera.target[2])] as [number, number, number],
    distance: number('distance', demo.camera.distance), yaw: number('yaw', demo.camera.yaw), pitch: number('pitch', demo.camera.pitch),
  };
  const overlays = text('overlays', '').split(',');
  const gizmos = overlays.includes('gizmos');
  const theme = text('theme', 'day') as ThemeName;
  document.body.style.background = THEMES[theme].background;

  const frame = (time: number, still: boolean): FrameInput => {
    const { target, distance, yaw, pitch } = cam;
    const camera: CameraState = {
      target, up: [0, 1, 0], fov: demo.camera.fov ?? 0.8,
      eye: [target[0] + distance * Math.sin(yaw) * Math.cos(pitch), target[1] + distance * Math.sin(pitch), target[2] + distance * Math.cos(yaw) * Math.cos(pitch)],
    };
    return {
      camera, alpha: 1, time, still, reveal: number('reveal', Infinity), highlight: number('highlight', -1),
      view: {
        ...DEFAULT_VIEW, theme, lighting, colorMode: text('mode', 'material') as ColorMode, shadows: on('shadows'), ambientOcclusion: on('ao'), bloom: on('bloom'),
        antialias: on('aa'), renderScale: number('scale', 1), exposure: number('exposure', 1),
        overlayBvh: overlays.includes('bvh'), overlayContacts: overlays.includes('contacts'), overlayJoints: overlays.includes('joints'),
      },
      lines: gizmos ? [{ a: [-1, 0.6, 3], b: [3.7, 2.2, 1.9], color: [0.82, 0.33, 0.23], width: 3 }, { a: [-3, 0.02, 3], b: [2, 0.02, 3], color: [0.2, 0.45, 0.6], width: 2 }] : [],
      spheres: gizmos ? [{ center: [-1.2, 0.8, -0.8], radius: 1.4, color: [0.82, 0.33, 0.23], alpha: 0.8 }] : [],
    };
  };
  const draw = (time: number, still = false): void => {
    renderer.resize(canvas.clientWidth * devicePixelRatio, canvas.clientHeight * devicePixelRatio);
    renderer.render(frame(time, still));
  };

  window.shoot = async () => {
    const time = number('time', 0.6), frames = number('frames', 1);
    for (let i = 0; i < frames; i++) {
      const now = query.get('move') === '1' ? time + i / 60 : time;
      if (demo.animate && query.has('move')) { demo.animate(now); world.updatePoses(); }
      draw(now, i > 0 && query.get('move') !== '1');
      // What only this scene needs is compiled on the way.
      if (renderer.missing > 0) await compiled(gpu.device);
      // The software rasteriser takes seconds per frame. Queueing hundreds would look like a hang to the browser.
      if (i % 4 === 3) await gpu.device.queue.onSubmittedWorkDone();
    }
    const blob = await renderer.capture();
    // Validation errors arrive asynchronously; do not hand out a picture that hides one.
    await gpu.device.queue.onSubmittedWorkDone();
    if (window.failed) throw new Error(window.failed);
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsDataURL(blob);
    });
  };
  if (query.get('still') === '1') return;

  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons === 0) return;
    cam.yaw -= e.movementX * 0.005;
    cam.pitch = Math.min(1.5, Math.max(-0.2, cam.pitch + e.movementY * 0.005));
  });
  canvas.addEventListener('wheel', (e) => { cam.distance *= Math.exp(e.deltaY * 0.001); }, { passive: true });
  const loop = (ms: number): void => {
    if (demo.animate) { demo.animate(ms / 1000); world.updatePoses(); }
    draw(ms / 1000);
    hud.textContent = `${gpu.adapterName}\n${world.visualCount} instances  ${renderer.gpuMs?.toFixed(2) ?? '?'} ms GPU`;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

start().catch((e: unknown) => { window.failed = String(e); console.error(e); });
