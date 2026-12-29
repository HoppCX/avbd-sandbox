// Development page: one figure of the Lab with the real solvers, renderer and interface, and the smallest possible main loop.
//   ?figure=<id>&theme=night&workers=1&panels=0&inspector=solver&mode=load
// Drag a body to pull on it (Alt: in this variant only), drag the background to orbit, wheel to zoom.
// `window.lab` serves tools/lab-demo/shoot.mjs.

import { createState, presentScene, stateActions, type AppActions } from '../../src/app/state.ts';
import { acquireDevice } from '../../src/gpu/device.ts';
import { FIGURES } from '../../src/lab/figures.ts';
import { cameraState } from '../../src/lab/framing.ts';
import { LAB_PANELS, LabWorld, labScene } from '../../src/lab/index.ts';
import type { FigureDef } from '../../src/lab/types.ts';
import * as v3 from '../../src/math/vec.ts';
import { cameraFrame } from '../../src/render/math.ts';
import { Renderer } from '../../src/render/renderer.ts';
import type { ColorMode } from '../../src/render/types.ts';
import type { CameraDesc, Vec3 } from '../../src/scene/types.ts';
import { mountUi } from '../../src/ui/App.tsx';
import { crowdedFigure, testFigure } from '../../tests/unit/lab-figure.ts';

interface LabHandle {
  /** Runs to the given simulated time, waiting for the solvers, and leaves the figure paused there. */
  runTo(seconds: number): Promise<void>;
  /** Takes hold of the body at a point on the canvas and moves the mouse by a number of pixels, without letting go. */
  drag(x: number, y: number, dx: number, dy: number): Promise<number>;
  picture(): Promise<string>;
  readonly world: LabWorld;
}
declare global {
  interface Window { lab?: LabHandle; failed?: string }
}

const query = new URLSearchParams(location.search);
const figures: readonly FigureDef[] = [...FIGURES, testFigure(), crowdedFigure()];

async function start(): Promise<void> {
  const canvas = document.querySelector<HTMLCanvasElement>('#view')!, root = document.querySelector<HTMLElement>('#ui')!;
  const gpu = await acquireDevice();
  const fail = (message: string): void => { window.failed = message; console.error(message); };
  gpu.device.addEventListener('uncapturederror', (e) => fail(e.error.message));

  const figure = figures.find((f) => f.id === query.get('figure')) ?? figures[0]!;
  const workers = Number(query.get('workers') ?? 0);
  const world = await LabWorld.create(gpu.device, figure, workers > 0 ? { workers } : {});
  const renderer = await Renderer.create(gpu, canvas);
  renderer.setWorld(world.render);

  const state = createState(query.get('theme') === 'night' ? 'night' : 'day');
  state.view.value = { ...state.view.value, colorMode: (query.get('mode') ?? 'material') as ColorMode, renderScale: Number(query.get('scale') ?? 1) };
  const port = (): { width: number; height: number } => ({ width: window.innerWidth, height: window.innerHeight });
  let camera: CameraDesc = world.scene.camera;
  const frameFigure = (): void => {
    camera = world.lab.frame(port(), [...document.querySelectorAll(LAB_PANELS)].map((el) => el.getBoundingClientRect()));
  };
  const nothing = (): void => {};
  const actions: AppActions = {
    ...stateActions(state),
    setParam: (key, value) => { world.setParams({ [key]: value }); state.params.value = world.params; },
    step: () => { state.playing.value = false; world.step(); }, reset: () => world.reset(), resetCamera: frameFigure,
    loadScene: (id) => { location.search = `?figure=${id}`; },
    setOption: nothing, resetParams: nothing, shareLink: nothing, saveImage: nothing, toggleRecording: nothing, drive: nothing, restart: () => location.reload(),
  };
  state.catalog.value = figures.map(labScene);
  presentScene(state, labScene(figure), {}, world.params, world.params);
  state.lab.value = world.lab.model;
  state.status.value = { kind: 'running' };
  if (query.get('panels') === '0') state.ui.visible.value = false;
  if (query.get('inspector') === 'solver') state.ui.inspector.value = 'solver';
  mountUi(root, state, actions);
  // The panels have their final size only after a layout with the real fonts.
  await new Promise(requestAnimationFrame);
  await document.fonts.ready;
  await new Promise(requestAnimationFrame);
  frameFigure();
  window.addEventListener('resize', frameFigure);

  const ray = (x: number, y: number): Vec3 => {
    const { width, height } = port(), f = cameraFrame(cameraState(camera), width / height);
    return v3.normalize(v3.add(f.forward, v3.add(v3.scale(f.right, ((2 * x) / width - 1) * f.tanX), v3.scale(f.up, (1 - (2 * y) / height) * f.tanY))));
  };
  /** Where the body was taken hold of. The mouse moves it in the plane through this point that faces the camera. */
  let held: Vec3 | null = null;
  const reach = (from: Vec3, x: number, y: number): Vec3 => {
    const { eye, target } = cameraState(camera), d = ray(x, y), forward = v3.normalize(v3.sub(target, eye));
    return v3.addScaled(eye, d, v3.dot(v3.sub(from, eye), forward) / v3.dot(d, forward));
  };
  const take = async (x: number, y: number): Promise<number> => {
    const hit = await world.pick(cameraState(camera).eye, ray(x, y));
    if (!hit?.dynamic) return -1;
    held = hit.point;
    world.grab(hit.body, hit.local, hit.point);
    return hit.body;
  };

  let shown = -1, highlight = -1;
  const draw = (alpha: number, time: number): void => {
    renderer.resize(canvas.clientWidth * devicePixelRatio, canvas.clientHeight * devicePixelRatio);
    renderer.render({
      camera: cameraState(camera), alpha, time, view: state.view.value, highlight, spheres: [],
      lines: world.pulls.map((p) => ({ a: p.from, b: p.to, color: [0.82, 0.33, 0.23], width: 2 })),
    });
    if (world.lab.version !== shown) { shown = world.lab.version; state.labVersion.value = shown; }
    state.labAnchors.value = world.lab.anchors(cameraState(camera), port());
    if (world.failure) fail(world.failure);
  };

  window.lab = {
    world,
    async runTo(seconds) {
      while (world.lab.time < seconds - 1e-6) await world.run(1);
      state.stats.value = world.stats;
    },
    async drag(x, y, dx, dy) {
      const body = await take(x, y);
      if (held) world.moveGrab(reach(held, x + dx, y + dy));
      return body;
    },
    async picture() {
      draw(1, 0);
      const blob = await renderer.capture();
      // Validation errors arrive asynchronously; do not hand out a picture that hides one.
      await gpu.device.queue.onSubmittedWorkDone();
      if (window.failed) throw new Error(window.failed);
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.readAsDataURL(blob);
      });
    },
  };
  if (query.get('still') === '1') return;

  canvas.addEventListener('pointerdown', async (e) => {
    canvas.setPointerCapture(e.pointerId);
    world.linked = !e.altKey;
    highlight = await take(e.clientX, e.clientY);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (held) world.moveGrab(reach(held, e.clientX, e.clientY));
    else if (e.buttons) camera = { ...camera, yaw: camera.yaw - e.movementX * 0.005, pitch: Math.min(1.5, Math.max(-0.1, camera.pitch + e.movementY * 0.005)) };
  });
  canvas.addEventListener('pointerup', () => { world.releaseGrab(); held = null; highlight = -1; });
  canvas.addEventListener('wheel', (e) => { camera = { ...camera, distance: camera.distance * Math.exp(e.deltaY * 0.001) }; }, { passive: true });

  const dt = world.params.dt;
  let last = performance.now(), owed = 0;
  const loop = (now: number): void => {
    const elapsed = Math.min(0.1, (now - last) / 1000);
    state.fps.value += 0.05 * (1 / Math.max(1e-3, elapsed) - state.fps.value);
    last = now;
    if (state.playing.value) owed += elapsed * Math.min(state.speed.value, world.maxSpeed);
    for (; owed >= dt; owed -= dt) world.step();
    if (world.stats.tick % 10 === 0) state.stats.value = world.stats;
    draw(state.playing.value ? owed / dt : 1, now / 1000);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

start().catch((e: unknown) => { window.failed = String(e); console.error(e); });
