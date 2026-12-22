import { describe, expect, it } from 'vitest';
import { OrbitCamera } from '../../src/app/camera.ts';
import { changed, decodeHash, encodeHash } from '../../src/app/hash.ts';
import { legendFor } from '../../src/app/legend.ts';
import { advance } from '../../src/app/loop.ts';
import { fileName } from '../../src/app/recorder.ts';
import * as v3 from '../../src/math/vec.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';

describe('links', () => {
  it('survive the trip through the address bar', () => {
    const state = {
      scene: 'cards', options: { levels: 9 }, params: { iterations: 20, method: 'vbd', gravity: [0, -1.62, 0], postStabilize: true, alpha: 0.95, kMax: 1e10 },
      camera: { target: [1, 2.5, -3], distance: 12, yaw: 0.4, pitch: -0.1 },
    } as const;
    expect(decodeHash(encodeHash(structuredClone(state) as unknown as Parameters<typeof encodeHash>[0]))).toEqual(state);
    expect(encodeHash({ scene: 'pile', options: {}, params: {}, camera: null })).toBe('#scene=pile');
  });

  it('ignore nonsense and refuse values that would hang the browser', () => {
    const empty = { scene: null, options: {}, params: {}, camera: null };
    expect(decodeHash('')).toEqual(empty);
    expect(decodeHash('#p.iterations=abc&p.nothing=3&p.method=magic&p.alpha=-1&c=1,2&o.x=NaN&p.gravity=1&p.toString=1')).toEqual(empty);
    expect(decodeHash('#p.iterations=99999999&p.substeps=0&p.dt=100').params).toEqual({ iterations: 500, substeps: 1, dt: 1 / 15 });
  });

  it('contain only what was changed', () => {
    expect(changed({ ...DEFAULT_PARAMS, gravity: [0, -9.81, 0], iterations: 4 }, DEFAULT_PARAMS)).toEqual({ iterations: 4 });
  });
});

describe('the clock', () => {
  const run = (frame: number, seconds: number, rate = 1): number[] => {
    let debt = 0;
    return Array.from({ length: Math.round(seconds / frame) }, () => {
      const step = advance(debt, frame, rate, 1 / 60);
      debt = step.debt;
      return step.ticks;
    });
  };
  const sum = (a: number[]): number => a.reduce((x, y) => x + y, 0);

  it.each([30, 60, 75, 120, 144])('keeps real time at %d Hz', (hz) => {
    expect(Math.abs(sum(run(1 / hz, 10)) - 600)).toBeLessThanOrEqual(1);
  });

  it('runs one tick per frame at 60 Hz in spite of jitter in the timestamps', () => {
    let debt = 0;
    for (let i = 0; i < 600; i++) {
      const step = advance(debt, 1 / 60 + (i % 2 ? 1e-6 : -1e-6), 1, 1 / 60);
      expect(step.ticks).toBe(1);
      debt = step.debt;
    }
  });

  it('slows down rather than fall behind', () => {
    expect(run(0.5, 5).every((n) => n === 2)).toBe(true);
    expect(advance(0, 0.5, 1, 1 / 60).debt).toBe(0);
  });

  it('follows the speed setting', () => {
    expect(sum(run(1 / 60, 8, 0.25))).toBeCloseTo(120, -1);
    expect(sum(run(1 / 60, 1, 0))).toBe(0);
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
    camera.setInset(300);
    settle(camera);
    expect(project(camera, [1, 2, 3])[0]).toBeCloseTo(600, 0);
    camera.setInset(0);
    camera.resize(500, 1000);
    settle(camera);
    const { eye, target } = camera.state();
    expect(v3.distance(eye, target)).toBeGreaterThan(2 * wide);
  });
});

it('explains the colours', () => {
  expect(legendFor('material', 5, 0)).toBeNull();
  expect(legendFor('speed', 5, 0)).toMatchObject({ kind: 'ramp' });
  const legend = legendFor('solver-color', 5, 2);
  expect(legend?.kind === 'swatches' && legend.items.length).toBe(6);
});

it('names files after the scene and the time', () => {
  expect(fileName('wall', new Date(2025, 0, 5, 9, 3, 7))).toBe('avbd-wall-20250105-090307');
});
