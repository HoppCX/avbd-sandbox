import { OrbitCamera } from '../../src/app/camera.ts';
import { SideBySide } from '../../src/app/side-by-side.ts';
import { createState } from '../../src/app/state.ts';
import { describe, expect, it, vi } from 'vitest';
import {
  MOST_BODIES, OFFERS, PLAIN_VBD, Peak, clampDivider, errorKind, lengthText, readingLines, rivalOf, rivalParams, sideNames, smallerOptions, RIVAL_KINDS,
} from '../../src/app/compare.ts';
import { decodeHash, encodeHash } from '../../src/app/hash.ts';
import { TwinPast, TwinWorld, meanDistance } from '../../src/app/twin.ts';
import { SCENES, defaultOptions, findScene } from '../../src/scene/catalog.ts';
import type { SceneDef, SceneDesc, SolverParams, Vec3 } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import type { Mark, Past, SimWorld } from '../../src/sim/types.ts';

describe('the other side', () => {
  it('differs in one thing only', () => {
    const differing = (a: SolverParams, b: SolverParams): string[] => (Object.keys(a) as (keyof SolverParams)[]).filter((k) => a[k] !== b[k]);
    const by = Object.fromEntries(RIVAL_KINDS.map((kind) => [kind, differing(DEFAULT_PARAMS, rivalParams(DEFAULT_PARAMS, rivalOf(kind, DEFAULT_PARAMS)))]));
    expect(by).toEqual({ method: ['method'], iterations: ['iterations'], alpha: ['alpha', 'contactAlpha'], beta: ['beta'] });
    // Whatever the scene uses, the other side uses the other.
    expect(rivalParams({ ...DEFAULT_PARAMS, method: 'vbd' }, PLAIN_VBD).method).toBe('avbd');
    expect(rivalOf('iterations', { ...DEFAULT_PARAMS, iterations: 1 })).toEqual({ by: 'iterations', value: 10 });
  });

  it('is called by what makes it different', () => {
    const names = (kind: (typeof RIVAL_KINDS)[number]): string[] => sideNames(DEFAULT_PARAMS, rivalOf(kind, DEFAULT_PARAMS)).map((n) => `${n.method}, ${n.detail}`);
    expect(names('method')).toEqual(['AVBD, 10 iterations', 'VBD, 10 iterations']);
    expect(names('iterations')).toEqual(['AVBD, 10 iterations', 'AVBD, 2 iterations']);
    expect(names('alpha')).toEqual(['AVBD, \u03b1 = 0.95', 'AVBD, \u03b1 = 0']);
    expect(sideNames(DEFAULT_PARAMS, { by: 'iterations', value: 1 })[1].detail).toBe('1 iteration');
  });

  it('survives the trip through the address bar', () => {
    const state = { scene: 'cards', options: {}, params: {}, camera: null };
    for (const kind of RIVAL_KINDS) {
      const compare = { rival: rivalOf(kind, DEFAULT_PARAMS), at: 0.25 };
      expect(decodeHash(encodeHash({ ...state, compare })).compare).toEqual(compare);
    }
    expect(encodeHash({ ...state, compare: { rival: PLAIN_VBD, at: 0.5 } })).toBe('#scene=cards&vs=method&at=0.500');
    expect(decodeHash('#at=7&vs=iterations,1e9').compare).toEqual({ rival: { by: 'iterations', value: 500 }, at: 1 });
    for (const nonsense of ['vs=', 'vs=gamma,1', 'vs=alpha', 'vs=beta,x', 'vs=iterations,-1', 'at=0.3']) expect(decodeHash(`#${nonsense}`).compare).toBeNull();
  });
});

/** What a scene shrinks to. */
function shrunk(scene: SceneDef, most: number): { bodies: number } {
  const options = defaultOptions(scene);
  return { bodies: scene.build(smallerOptions(scene, options, scene.build(options).bodies.length, most)!).bodies.length };
}

describe('the past of two worlds', () => {
  /** Remembers the ticks from `first` to `last`; with `last` before `first` it has had no memory to do so. */
  const past = (first: number, last: number): Past & { shown: number[] } => {
    const shown: number[] = [];
    return {
      first, last, shown, alpha: 1,
      get at() { return shown.at(-1) ?? null; },
      show(at) { if (last >= first) shown.push(at); },
      resume: () => shown.at(-1) ?? 100,
      mark: (): Mark => ({ tick: 100 }),
      holds: () => last >= first,
      revert: () => last >= first,
    };
  };

  it('reaches as far back as both remember', () => {
    const a = past(10, 100), b = past(40, 100), both = new TwinPast(a, b);
    expect([both.first, both.last]).toEqual([40, 100]);
    both.show(60);
    expect([a.shown, b.shown]).toEqual([[60], [60]]);
    expect(both.revert(both.mark())).toBe(true);
  });

  it('is nothing when only one of them remembers', () => {
    for (const [a, b] of [[past(10, 100), past(0, -1)], [past(0, -1), past(10, 100)]] as const) {
      const both = new TwinPast(a, b);
      expect(both.last).toBeLessThan(both.first);
      both.show(60);
      expect([a.shown, b.shown, both.at]).toEqual([[], [], null]);
      expect(both.revert(both.mark())).toBe(false);
    }
  });
});

describe('scenes', () => {
  it('offered for comparison exist', () => {
    for (const id of Object.keys(OFFERS)) expect(findScene(id), id).toBeDefined();
  });

  it('too large to be solved twice come in a smaller size', () => {
    for (const def of SCENES) expect(def.build(defaultOptions(def)).bodies.length, def.id).toBeLessThanOrEqual(MOST_BODIES);
    const some = shrunk(findScene('pile')!, 3000);
    expect(some.bodies).toBeLessThanOrEqual(3000);
    expect(some.bodies).toBeGreaterThan(2000);
    // The cloth alone is too large, however little falls on it.
    const rain = findScene('clothrain')!, cloth = smallerOptions(rain, { count: 3000, cloth: 150 }, 25_501);
    expect(rain.build(cloth!).bodies.length).toBeLessThanOrEqual(MOST_BODIES);
    expect(smallerOptions(findScene('pendulum')!, { angle: 60 }, 50, 10)).toBeNull();
  });
});

describe('readings', () => {
  it('stay in one unit and end in the metre', () => {
    expect([0, 0.00002, 0.00042, 0.0072, 0.0314, 0.36, 1.234, 250, Infinity].map(lengthText)).toEqual(['0 mm', '0 mm', '0.4 mm', '7.2 mm', '31 mm', '360 mm', '1.2 m', '250 m', '\u221e']);
  });

  it('speak of what the scene consists of', () => {
    expect(errorKind(findScene('pendulum')!.build({}))).toBe('joints');
    expect(errorKind(findScene('cards')!.build({}))).toBe('contacts');
    expect(errorKind({ joints: [], springs: [{ mode: 'spring' }] } as unknown as SceneDesc)).toBeNull();
    expect(readingLines({ kind: 'joints', errors: [0.004, 0.03], apart: 0.5 })).toEqual([['joints off by up to 4 mm'], ['joints off by up to 30 mm', '500 mm apart on average']]);
    expect(readingLines({ kind: null, errors: null, apart: null })).toEqual([[], []]);
  });

  it('show the largest error of the last second', () => {
    const peak = new Peak();
    expect(peak.value).toBeNull();
    peak.push(0, 3);
    for (let t = 0.1; t < 0.95; t += 0.1) peak.push(t, 1);
    expect(peak.value).toBe(3);
    peak.push(1.05, 2);
    expect(peak.value).toBe(2);
  });

  it('measure how far twins are apart, but not those that are gone', () => {
    const at = (p: Vec3): number[] => [...p, 0, 0, 0, 0, 1];
    const poses = new Float32Array([...at([0, 0, 0]), ...at([1, 0, 0]), ...at([NaN, 0, 0]), ...at([0, 3, 4]), ...at([1, 1, 0]), ...at([0, 0, 0])]);
    expect(meanDistance(poses, [0, 1, 2])).toBe(3);
    expect(meanDistance(poses, [])).toBe(0);
  });
});

it('the divider can always be found again', () => {
  expect([clampDivider(-3), clampDivider(0.4), clampDivider(2)]).toEqual([0.02, 0.4, 0.98]);
});

describe('two worlds as one', () => {
  const NAMES = ['step', 'pick', 'grab', 'moveGrab', 'releaseGrab', 'spawn', 'addMaterial', 'remove', 'field', 'cut', 'link', 'setMotorSpeed', 'setBodyVelocity', 'refreshTree', 'destroy'] as const;
  function fake() {
    const calls = Object.fromEntries(NAMES.map((n) => [n, vi.fn()])) as unknown as Record<(typeof NAMES)[number], ReturnType<typeof vi.fn>>;
    const world = {
      ...calls, params: DEFAULT_PARAMS as SolverParams, scene: { bodies: [], joints: [], springs: [] }, stats: { tick: 0, maxPenetration: 0 }, ready: Promise.resolve(), progress: 1,
      setParams(patch: Partial<SolverParams>) { world.params = { ...world.params, ...patch }; },
    };
    return world;
  }
  const pair = (side: () => 0 | 1 = () => 0) => {
    const a = fake(), b = fake();
    return { a, b, twin: new TwinWorld({} as GPUDevice, a as unknown as SimWorld, b as unknown as SimWorld, { by: 'iterations', value: 2 }, side) };
  };

  it('get every tick and every act alike', () => {
    const { a, b, twin } = pair();
    twin.step();
    twin.grab(3, [0, 1, 0], [1, 1, 1]);
    twin.moveGrab([2, 2, 2]);
    twin.releaseGrab();
    twin.spawn({ shape: { type: 'sphere', radius: 1 }, pos: [0, 0, 0] });
    twin.remove(4);
    twin.field({ kind: 'blast', center: [0, 0, 0], radius: 1, strength: 2 });
    twin.cut([0, 0, 0], [1, 0, 0], [0, 1, 0]);
    twin.setMotorSpeed(1, 2);
    twin.setBodyVelocity(1, [1, 0, 0]);
    for (const name of NAMES) expect(b[name].mock.calls, name).toEqual(a[name].mock.calls);
    expect(a.step).toHaveBeenCalledOnce();
  });

  it('keep what makes them different when a parameter changes', () => {
    const { a, b, twin } = pair();
    expect([a.params.iterations, b.params.iterations]).toEqual([10, 2]);
    twin.setParams({ iterations: 30, gravity: [0, -1.6, 0] });
    expect([a.params.iterations, b.params.iterations]).toEqual([30, 2]);
    expect(b.params.gravity).toEqual([0, -1.6, 0]);
    expect(twin.params).toBe(a.params);
  });

  it('are asked on the side that the ray belongs to', async () => {
    let side: 0 | 1 = 0;
    const { a, b, twin } = pair(() => side);
    await twin.pick([0, 0, 0], [0, 0, -1]);
    side = 1;
    await twin.pick([0, 0, 0], [0, 0, -1]);
    expect([a.pick, b.pick].map((f) => f.mock.calls.length)).toEqual([1, 1]);
  });

  it('part: the second goes and the first is handed back alive', () => {
    const { a, b, twin } = pair();
    expect(twin.separate()).toBe(a);
    expect(b.destroy).toHaveBeenCalledOnce();
    expect(a.destroy).not.toHaveBeenCalled();
  });
});

it('the divider of a new comparison goes to the middle of the scene, not of the window', () => {
  const state = createState(), camera = new OrbitCamera();
  camera.resize(900, 560);
  camera.setInsets({ left: 250 });
  camera.settle();
  const sides = new SideBySide(state, camera);
  sides.enter();
  expect(sides.at).toBeCloseTo((250 + 900) / 2 / 900, 6);
  sides.enter(true);
  expect(state.divider.value).toBeCloseTo((250 + 900) / 2 / 900, 6);
  sides.moveTo(0.3);
  expect(sides.at).toBeCloseTo(0.3, 6);
});
