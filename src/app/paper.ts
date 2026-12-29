// A small scene moved by the processor and drawn with ink, for browsers in which nothing else of the sandbox runs.
import { CpuWorld } from '../cpu/world.ts';
import type { ThemeName } from '../render/types.ts';
import { defaultOptions } from '../scene/catalog.ts';
import { groundHeight } from '../scene/ground.ts';
import type { Quat, SceneDef, SceneRuntime, Vec3 } from '../scene/types.ts';
import { DEFAULT_PARAMS } from '../sim/defaults.ts';
import { OrbitCamera } from './camera.ts';
import { Sketch } from './sketch.ts';

/** Metres that the view is lifted, for what flies. */
const HEADROOM = 1;

const nothing = (): void => {};

/** Plays the first `seconds` of a scene over and over, or only shows how it starts. Returns what ends it. */
export function playOnPaper(canvas: HTMLCanvasElement, def: SceneDef, theme: ThemeName, seconds: number, still: boolean): () => void {
  const camera = new OrbitCamera();
  let play = begin(def, canvas), frame = 0, last = 0, owed = 0;
  camera.floor = play.ground;
  const show = (): void => {
    const { clientWidth: width, clientHeight: height } = canvas;
    camera.resize(width, height);
    // No panels around it, so it may be closer than on the page of the sandbox, unless that is narrow.
    const [x, y, z] = play.camera.target;
    camera.frame({ ...play.camera, target: [x, y + HEADROOM, z], distance: play.camera.distance * Math.max(1, (1.8 * height) / width) }, true);
    play.drawing?.draw(camera.state(), theme, play.at);
  };
  const next = (now: number): void => {
    frame = requestAnimationFrame(next);
    // One step per frame at most: a slow processor shows it slowly.
    owed = Math.min(DEFAULT_PARAMS.dt, owed + (now - last) / 1000);
    last = now;
    if (owed < DEFAULT_PARAMS.dt * 0.9 || document.hidden) return;
    owed = 0;
    if (play.time() > seconds) play = begin(def, canvas);
    else play.step();
    show();
  };
  const resized = new ResizeObserver(show);
  resized.observe(canvas);
  if (!still) frame = requestAnimationFrame(next);
  return () => {
    cancelAnimationFrame(frame);
    resized.disconnect();
  };
}

function begin(def: SceneDef, canvas: HTMLCanvasElement) {
  const scene = def.build(defaultOptions(def)), params = { ...DEFAULT_PARAMS, ...scene.params };
  const world = new CpuWorld(scene, params), { bodies } = world;
  let tick = 0;
  const runtime: SceneRuntime = {
    get time() { return tick * params.dt; },
    get tick() { return tick; },
    setBodyVelocity: (body, linear, angular = [0, 0, 0]) => {
      bodies.v.set(linear, 3 * body);
      bodies.w.set(angular, 3 * body);
    },
    setMotorSpeed: (joint, speed) => world.setMotorSpeed(joint, speed),
    setWind: (wind) => world.setParams({ wind }),
    spawn: nothing,
    field: nothing,
    input: { x: 0, y: 0, action: false },
  };
  return {
    camera: scene.camera, ground: groundHeight(scene), drawing: Sketch.of(scene, canvas),
    time: () => tick * params.dt,
    step: () => {
      scene.update?.(runtime);
      world.step();
      tick++;
    },
    at: (body: number) => ({ pos: [...bodies.x.subarray(3 * body, 3 * body + 3)] as Vec3, rot: [...bodies.q.subarray(4 * body, 4 * body + 4)] as Quat }),
  };
}
