import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrbitCamera } from '../../src/app/camera.ts';
import { sceneInsets, type Rect } from '../../src/app/clearance.ts';
import { changed, decodeHash, encodeHash, snap } from '../../src/app/hash.ts';
import { legendFor } from '../../src/app/legend.ts';
import { Governor } from '../../src/app/governor.ts';
import { advance, locked, Loop } from '../../src/app/loop.ts';
import { fileName, formatFor } from '../../src/app/recorder.ts';
import * as v3 from '../../src/math/vec.ts';
import type { CameraDesc } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS, PARAM_LIMITS } from '../../src/sim/defaults.ts';
import { PARAMS } from '../../src/ui/params.tsx';

describe('links', () => {
  it('survive the trip through the address bar', () => {
    const state = {
      scene: 'cards', options: { levels: 9 }, params: { iterations: 20, method: 'vbd', gravity: [0, -1.62, 0], postStabilize: true, alpha: 0.95, kMax: 1e10 },
      camera: { target: [1, 2.5, -3], distance: 12, yaw: 0.4, pitch: -0.1 }, compare: { rival: { by: 'iterations', value: 3 }, at: 0.375 },
    } as const;
    expect(decodeHash(encodeHash(structuredClone(state) as unknown as Parameters<typeof encodeHash>[0]))).toEqual(state);
    expect(encodeHash({ scene: 'pile', options: {}, params: {}, camera: null, compare: null })).toBe('#scene=pile');
  });

  it('ignore nonsense and refuse values that would hang the browser', () => {
    const empty = { scene: null, options: {}, params: {}, camera: null, compare: null };
    expect(decodeHash('')).toEqual(empty);
    expect(decodeHash('#p.iterations=abc&p.nothing=3&p.method=magic&p.alpha=-1&c=1,2&o.x=NaN&p.gravity=1&p.toString=1')).toEqual(empty);
    expect(decodeHash('#p.iterations=99999999&p.substeps=0&p.dt=100').params).toEqual({ iterations: 500, substeps: 1, dt: 1 / 15 });
  });

  it('keep parameters within what their sliders offer', () => {
    expect(decodeHash('#p.wind=3,0,-1e9&p.airDensity=1e9').params).toEqual({ wind: [3, 0, -60], airDensity: 1000 });
    expect(decodeHash('#p.alpha=7&p.gamma=40&p.kStart=0&p.frictionScale=1e30&p.gravity=0,-1e9,0').params)
      .toEqual({ alpha: 1, gamma: 0.999, kStart: 0.001, frictionScale: 2, gravity: [0, -25, 0] });
    for (const p of PARAMS) {
      if (p.id === 'gravity') continue;
      const [lo, hi] = PARAM_LIMITS[p.id as keyof typeof PARAM_LIMITS];
      expect(lo, p.id).toBe(p.scale.min);
      if (p.id === 'iterations' || p.id === 'substeps') expect(hi, p.id).toBeGreaterThanOrEqual(p.scale.max);
      else expect(hi, p.id).toBe(p.scale.max);
    }
  });

  it('look at nothing out of this world', () => {
    const far = decodeHash('#c=1e300,-1e300,2,1e300,1e9,-7').camera!, near = decodeHash('#c=0,0,0,1e-300,0,0').camera!;
    expect(Math.max(...far.target.map(Math.abs), far.distance, Math.abs(far.yaw))).toBeLessThanOrEqual(10_000);
    expect([far.target[2], far.distance, near.distance]).toEqual([2, 2000, 0.25]);
  });

  it('bring options to a value that their slider has', () => {
    const count = { id: 'n', label: '', min: 1, max: 40, step: 1, value: 5 }, size = { ...count, min: 0.5, max: 2, step: 0.1 };
    expect([20.5, -3, 1e9, 7].map((v) => snap(count, v))).toEqual([21, 1, 40, 7]);
    expect([0.74, 0.5, 9].map((v) => snap(size, v))).toEqual([0.7, 0.5, 2]);
    expect(snap({ ...count, max: 1e5, scale: 'log' }, 1234.5)).toBe(1235);
  });

  it('contain only what was changed', () => {
    expect(changed({ ...DEFAULT_PARAMS, gravity: [0, -9.81, 0], iterations: 4 }, DEFAULT_PARAMS)).toEqual({ iterations: 4 });
  });
});

describe('the clock', () => {
  const run = (frame: number, seconds: number, rate = 1): number[] => {
    let debt = 1 / 60;
    return Array.from({ length: Math.round(seconds / frame) }, () => {
      const step = advance(debt, frame * rate, 1 / 60);
      debt = step.debt;
      return step.ticks;
    });
  };
  const sum = (a: number[]): number => a.reduce((x, y) => x + y, 0);

  it.each([30, 60, 75, 120, 144])('keeps real time at %d Hz', (hz) => {
    expect(Math.abs(sum(run(1 / hz, 10)) - 600)).toBeLessThanOrEqual(1);
  });

  it('runs one tick per frame at 60 Hz in spite of jitter in the timestamps', () => {
    let debt = 1 / 60;
    for (let i = 0; i < 600; i++) {
      const step = advance(debt, 1 / 60 + (i % 2 ? 1e-6 : -1e-6), 1 / 60);
      expect(step.ticks).toBe(1);
      expect(step.debt * 60).toBeCloseTo(1, 2); // the picture shows the state just computed
      debt = step.debt;
    }
  });

  it('slows down rather than fall behind', () => {
    expect(run(0.5, 5).every((n) => n === 2)).toBe(true);
    expect(advance(1 / 60, 0.5, 1 / 60).debt).toBe(1 / 60);
  });

  it('gives each tick the same moments on displays that nearly fit', () => {
    const tick = 1 / 60;
    expect(locked(1 / 59.94, tick)).toBe(tick);
    expect(locked(1 / 119.88, tick)).toBe(tick / 2);
    expect(locked(1 / 240, tick)).toBe(tick / 4);
    expect(locked(1 / 30, tick)).toBe(2 * tick);
    expect(locked(2 / 60, tick)).toBe(2 * tick); // double speed
    for (const hz of [75, 90, 144, 165]) expect(locked(1 / hz, tick)).toBeNull();
  });

  it('does not run while time stands still, however much of the last tick is on show', () => {
    expect(advance(1 / 60, 0, 1 / 60)).toEqual({ ticks: 0, debt: 1 / 60, lost: 0 });
  });

  it('follows the speed setting', () => {
    expect(sum(run(1 / 60, 8, 0.25))).toBeCloseTo(120, -1);
    expect(sum(run(1 / 60, 1, 0))).toBe(0);
  });
});

describe('the loop', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Runs the real loop against a display and a GPU that works off what it is given in order. Costs in milliseconds. */
  const play = async (o: { hz: number; tick: number; picture: number; seconds: number; lazy?: boolean }): Promise<{ fps: number; speed: number; polls: number }> => {
    let now = 0, gpuFree = 0, frames = 0, ticks = 0, polls = 0;
    let next: ((t: number) => void) | null = null;
    const waiting: { at: number; done(): void }[] = [];
    /** Firefox looks only when something is submitted, or every 100 ms. */
    const look = (): void => { while (waiting[0] && waiting[0].at <= now) waiting.shift()!.done(); };
    const submit = (cost: number): void => {
      look();
      gpuFree = Math.max(gpuFree, now) + cost;
    };
    vi.stubGlobal('requestAnimationFrame', (f: (t: number) => void) => { next = f; return 1; });
    vi.stubGlobal('performance', { now: () => now });
    const governor = new Governor();
    governor.enabled = false; // tests/unit/governor.test.ts has it
    const loop = new Loop({
      tickLength: () => 1 / 60, rate: () => 1, tick: () => { ticks++; submit(o.tick); }, draw: () => { frames++; submit(o.picture); return true; },
      idle: () => new Promise((resolve) => { waiting.push({ at: gpuFree, done: () => resolve(null) }); }), poll: () => { polls++; submit(0); }, measured: () => ({ drawing: null, tick: null }),
    }, governor);
    loop.start();
    for (let i = 1; i <= o.seconds * o.hz; i++) {
      const before = now;
      now = (i * 1000) / o.hz;
      if (!o.lazy || Math.floor(now / 100) > Math.floor(before / 100)) look();
      await new Promise((r) => setTimeout(r, 0));
      next!(now);
      await new Promise((r) => setTimeout(r, 0));
    }
    return { fps: frames / o.seconds, speed: ticks / 60 / o.seconds, polls };
  };

  it('keeps its pace in a browser that is slow to tell that work is done', async () => {
    for (const load of [{ hz: 144, tick: 3, picture: 7 }, { hz: 60, tick: 14, picture: 6 }]) {
      const prompt = await play({ ...load, seconds: 4 }), lazy = await play({ ...load, seconds: 4, lazy: true });
      expect(lazy.polls).toBeGreaterThan(0);
      // It hears one refresh late at worst. Without the polls it would be 20 frames per second in both cases.
      expect(lazy.fps).toBeGreaterThan(0.8 * prompt.fps);
      expect(lazy.speed).toBeGreaterThan(0.9 * prompt.speed);
    }
  });

  it('gives up the second tick of a frame, and not the frame rate, when the GPU cannot keep up', async () => {
    const heavy = await play({ hz: 60, tick: 40, picture: 8, seconds: 6 });
    expect(heavy.fps).toBeGreaterThan(18);
    expect(heavy.speed).toBeGreaterThan(0.3);
    const middling = await play({ hz: 60, tick: 20, picture: 8, seconds: 6 });
    expect(middling.fps).toBeGreaterThan(30);
  });

  it('runs two ticks per frame where that is what real time takes', async () => {
    expect((await play({ hz: 30, tick: 10, picture: 6, seconds: 4 })).speed).toBeGreaterThan(0.98);
    expect((await play({ hz: 60, tick: 14, picture: 6, seconds: 6 })).speed).toBeGreaterThan(0.9);
  });
});

describe('the moves the camera makes by itself', () => {
  const make = (): OrbitCamera => {
    const camera = new OrbitCamera();
    camera.resize(1500, 1000);
    camera.frame({ target: [0, 1, 0], distance: 10, yaw: 0.7, pitch: 0.3 });
    return camera;
  };
  const run = (camera: OrbitCamera, seconds: number): void => { for (let i = 0; i < seconds * 60; i++) camera.update(1 / 60); };
  const eye = (camera: OrbitCamera): v3.Vec3 => camera.state().eye;

  it('open a scene from elsewhere and end exactly on its view', () => {
    const camera = make(), home = eye(camera);
    camera.open(1);
    expect(v3.distance(eye(camera), home)).toBeGreaterThan(2);
    run(camera, 4);
    expect(eye(camera)).toEqual(home);
    expect(camera.strayed).toBe(false);
  });

  it('can wait for the scene, and are not begun when somebody has turned the view meanwhile', () => {
    const camera = make(), home = eye(camera);
    camera.open(1, true);
    const start = eye(camera);
    run(camera, 5);
    expect(eye(camera)).toEqual(start);
    camera.go();
    run(camera, 4);
    expect(eye(camera)).toEqual(home);

    camera.open(1, true);
    camera.orbit(40, 0);
    run(camera, 1);
    const chosen = eye(camera);
    camera.go();
    run(camera, 4);
    expect(eye(camera)).toEqual(chosen);
  });

  it('are given up without a jump when somebody takes over', () => {
    const camera = make();
    camera.open(1);
    run(camera, 0.5);
    const before = eye(camera);
    camera.orbit(1, 0);
    camera.update(1 / 60);
    expect(v3.distance(eye(camera), before)).toBeLessThan(0.1);
    run(camera, 5);
    expect(v3.distance(eye(camera), before)).toBeLessThan(0.1);
  });

  it('sway only when nobody has done anything for a while, and stay where they are when somebody comes back', () => {
    const camera = make(), home = eye(camera);
    camera.sways = true;
    run(camera, 10);
    expect(eye(camera)).toEqual(home);
    run(camera, 16);
    const swayed = eye(camera);
    expect(v3.distance(swayed, home)).toBeGreaterThan(0.2);
    camera.wake();
    expect(v3.distance(eye(camera), swayed)).toBeLessThan(1e-9);
    run(camera, 5);
    expect(v3.distance(eye(camera), swayed)).toBeLessThan(1e-3);
  });

  it('bring what was double-clicked to the middle', () => {
    const camera = make();
    camera.focus([1, 0.5, 2]);
    run(camera, 1);
    expect(camera.state().target).toEqual([1, 0.5, 2]);
  });
});

describe('the camera', () => {
  const make = (): OrbitCamera => {
    const camera = new OrbitCamera();
    camera.resize(1500, 1000);
    camera.frame({ target: [1, 2, 3], distance: 10, yaw: 0.7, pitch: 0.3 });
    return camera;
  };
  const settle = (camera: OrbitCamera): void => { for (let i = 0; i < 200; i++) camera.update(1 / 60); };
  /** Where a world point lands on the canvas. */
  const project = (camera: OrbitCamera, p: v3.Vec3): [number, number] => {
    const { eye, fov } = camera.state();
    const { right, up, forward } = camera.basis();
    const d = v3.sub(p, eye);
    const s = 500 / Math.tan(fov / 2) / v3.dot(d, forward);
    return [750 + v3.dot(d, right) * s, 500 - v3.dot(d, up) * s];
  };

  it('looks along -Z at yaw 0 and from above at positive pitch', () => {
    const camera = make();
    camera.frame({ target: [0, 0, 0], distance: 10, yaw: 0, pitch: 0 });
    expect(camera.basis().forward[2]).toBeCloseTo(-1);
    camera.frame({ target: [0, 0, 0], distance: 10, yaw: 0, pitch: 0.5 });
    expect(camera.state().eye[1]).toBeGreaterThan(4);
  });

  it('casts rays that agree with the picture', () => {
    const camera = make();
    const { origin, direction } = camera.ray(300, 220);
    const [x, y] = project(camera, v3.addScaled(origin, direction, 7));
    expect(x).toBeCloseTo(300, 3);
    expect(y).toBeCloseTo(220, 3);
  });

  it('zooms towards the cursor', () => {
    const camera = make();
    const { origin, direction } = camera.ray(1100, 300);
    // The point under the cursor at the depth of the target.
    const t = v3.dot(v3.sub(camera.state().target, origin), camera.basis().forward) / v3.dot(direction, camera.basis().forward);
    const point = v3.addScaled(origin, direction, t);
    camera.dolly(0.5, 1100, 300);
    settle(camera);
    const [x, y] = project(camera, point);
    expect(x).toBeCloseTo(1100, 0);
    expect(y).toBeCloseTo(300, 0);
  });

  it('drags the scene along with the cursor', () => {
    const camera = make();
    const before = project(camera, [1, 2, 3]);
    camera.pan(80, -30);
    settle(camera);
    const after = project(camera, [1, 2, 3]);
    expect(after[0] - before[0]).toBeCloseTo(80, 0);
    expect(after[1] - before[1]).toBeCloseTo(-30, 0);
  });

  it('stays above the ground, steps back in narrow windows, makes room for a panel and finds its way home', () => {
    const camera = make();
    camera.floor = 0;
    camera.orbit(200, -2000);
    settle(camera);
    expect(camera.state().eye[1]).toBeGreaterThan(0.1);
    camera.reset();
    settle(camera);
    const home = make().state();
    expect(v3.distance(camera.state().eye, home.eye)).toBeLessThan(1e-3);
    const wide = v3.distance(home.eye, home.target);
    camera.setInsets({ right: 300 });
    settle(camera);
    expect(project(camera, [1, 2, 3])[0]).toBeCloseTo(600, 0);
    camera.setInsets({});
    camera.resize(500, 1000);
    settle(camera);
    const { eye, target } = camera.state();
    expect(v3.distance(eye, target)).toBeGreaterThan(2 * wide);
  });

  it('shows the scene in the part that a sheet leaves free, from the same height', () => {
    const camera = make();
    const plain = camera.state();
    camera.setInsets({ top: 40, bottom: 160 });
    settle(camera);
    const [x, y] = project(camera, [1, 2, 3]);
    expect(x).toBeCloseTo(750, 3);
    expect(y).toBeCloseTo(440, 3);
    expect(camera.state().eye[1]).toBeCloseTo(plain.eye[1], 1);
    // Rays and zooming go by the same picture.
    camera.dolly(0.5, 900, 200);
    const { origin, direction } = camera.ray(900, 200);
    const depth = v3.dot(v3.sub([1, 2, 3], origin), camera.basis().forward) / v3.dot(direction, camera.basis().forward);
    const point = v3.addScaled(origin, direction, depth);
    settle(camera);
    expect(project(camera, point)[0]).toBeCloseTo(900, 0);
    expect(project(camera, point)[1]).toBeCloseTo(200, 0);
  });

  it('never loses itself under the ground', () => {
    const camera = make();
    camera.floor = 0;
    for (let i = 0; i < 12; i++) { camera.dolly(0.6, 700, 930); settle(camera); }
    const { target, eye } = camera.state();
    expect(target[1]).toBeGreaterThanOrEqual(0);
    expect(eye[1]).toBeGreaterThan(target[1]);
    camera.pan(0, -4000);
    settle(camera);
    expect(camera.state().target[1]).toBeGreaterThanOrEqual(0);
    // Zooming in on the ground keeps the spot under the cursor.
    const other = make();
    other.floor = 0;
    const { origin, direction } = other.ray(700, 930);
    const spot = v3.addScaled(origin, direction, -origin[1] / direction[1]);
    other.dolly(0.6, 700, 930);
    settle(other);
    expect(project(other, spot)[0]).toBeCloseTo(700, 0);
    expect(project(other, spot)[1]).toBeCloseTo(930, 0);
  });

  it('finds its way back from a ride, and knows when it has strayed', () => {
    const camera = make();
    expect(camera.strayed).toBe(false);
    const start = camera.state();
    camera.carry([40, 0, -7]);
    settle(camera);
    expect(camera.strayed).toBe(false);
    const same = { target: [1, 2, 3], distance: 10, yaw: 0.7, pitch: 0.3 } satisfies CameraDesc;
    camera.reframe(same);
    expect(v3.distance(camera.state().eye, start.eye)).toBeLessThan(1e-6);
    // A larger version of the scene gets its own opening view, unless one has turned to look from elsewhere.
    camera.reframe({ ...same, distance: 20 });
    expect(camera.describe().distance).toBe(20);
    camera.orbit(300, 0);
    expect(camera.strayed).toBe(true);
    const mine = camera.describe();
    camera.reframe(same);
    expect(camera.describe()).toEqual(mine);
    camera.reset();
    expect(camera.strayed).toBe(false);
    expect(camera.describe().distance).toBe(10);
  });
});

describe('the room for a scene', () => {
  const box = (left: number, top: number, width: number, height: number): Rect => ({ left, top, right: left + width, bottom: top + height });
  const middle = (port: { width: number }, i: { left: number; right: number }): number => (i.left + port.width - i.right) / 2;

  it('ends where an open inspector begins', () => {
    const port = { width: 1200, height: 750 };
    const insets = sceneInsets(port, [box(836, 12, 344, 650)], [box(20, 14, 350, 260)]);
    expect(insets).toEqual({ left: 0, top: 0, right: 364, bottom: 0 });
  });

  it('is in the middle of a wide window, and moves away from the caption in a narrower one', () => {
    const caption = box(20, 14, 350, 260);
    expect(middle({ width: 2560 }, sceneInsets({ width: 2560, height: 1300 }, [], [caption]))).toBe(1280);
    const port = { width: 1440, height: 850 }, insets = sceneInsets(port, [], [caption]);
    expect(middle(port, insets)).toBeGreaterThan(740);
    // Hardly any smaller for it.
    expect(port.width - insets.left - insets.right).toBeGreaterThan(0.95 * 1.45 * port.height);
  });

  it('makes room for the caption in a window that has none to spare', () => {
    const port = { width: 1200, height: 750 }, insets = sceneInsets(port, [], [box(20, 14, 350, 240)]);
    // All but the margin that scenes leave empty anyway.
    expect(insets.left).toBeGreaterThan(250);
    expect(port.width - insets.left - insets.right).toBeGreaterThan(0.8 * 1.45 * port.height);
  });

  it('lies between the caption and the sheet on a phone', () => {
    const port = { width: 390, height: 844 }, caption = box(0, 0, 390, 130), dock = box(0, 741, 390, 103), sheet = box(0, 319, 390, 422);
    expect(sceneInsets(port, [dock], [caption])).toEqual({ left: 0, top: 130, right: 0, bottom: 103 });
    expect(sceneInsets(port, [sheet, dock], [caption])).toEqual({ left: 0, top: 130, right: 0, bottom: 525 });
  });

  it('is not squeezed into a slit: then the less important panel lies on top', () => {
    const insets = sceneInsets({ width: 1000, height: 700 }, [box(636, 12, 344, 600), box(20, 200, 596, 400)], []);
    expect(insets.right).toBe(364);
    expect(insets.left).toBe(0);
  });
});

it('explains the colours', () => {
  expect(legendFor('material', 5, 0)).toBeNull();
  expect(legendFor('speed', 5, 0)).toMatchObject({ kind: 'ramp' });
  const labels = (...of: Parameters<typeof legendFor>): string[] => { const l = legendFor(...of); return l?.kind === 'ramp' ? l.ticks.map((t) => t.label) : []; };
  expect(labels('error', 5, 0, { mode: 'error', span: [-4, -2] })).toEqual(['100 \u00b5m', '300 \u00b5m', '1 mm', '3 mm', '10 mm']);
  // The span of the mode before, for a moment after switching.
  expect(labels('error', 5, 0, { mode: 'load', span: [0, 12] })).toEqual(labels('error', 5, 0));
  const legend = legendFor('solver-color', 5, 2);
  expect(legend?.kind === 'swatches' && legend.items.length).toBe(6);
});

it('names files after the scene and the time', () => {
  expect(fileName('wall', new Date(2025, 0, 5, 9, 3, 7))).toBe('avbd-wall-20250105-090307');
});

it('films in the format that plays in most places, if the picture has a size for it', () => {
  const all = (): boolean => true;
  expect(formatFor(1920, 1080, all)).toMatch(/^video\/mp4/);
  expect(formatFor(1921, 1080, all)).toMatch(/^video\/webm/);
  expect(formatFor(1920, 1080, (f) => f.startsWith('video/webm'))).toMatch(/vp9/);
  expect(formatFor(1920, 1080, () => false)).toBeUndefined();
});
