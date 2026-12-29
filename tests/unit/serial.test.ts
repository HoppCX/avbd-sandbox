import { beforeAll, describe, expect, it } from 'vitest';
import { SCENES, defaultOptions } from '../../src/scene/catalog.ts';
import { SceneBuilder, validateScene } from '../../src/scene/builder.ts';
import { placedHull } from '../../src/math/hull.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import { createRng } from '../../src/math/rng.ts';
import { decodeWorld, encodeWorld, fromLinkText, MOST, readWorld, toLinkText, WorldFormatError, writeWorld, type SavedWorld } from '../../src/scene/serial.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import type { Quat, SceneDesc, Vec3 } from '../../src/scene/types.ts';

const CAP = 3000;
const build = (id: string): SceneDesc => {
  const def = SCENES.find((s) => s.id === id)!, options = defaultOptions(def);
  if (options.count) options.count = Math.min(options.count, CAP);
  const { update: _, ...scene } = def.build(options);
  return scene;
};
const run = <T>(job: Generator<void, T>): T => {
  for (;;) {
    const step = job.next();
    if (step.done) return step.value;
  }
};
const trip = (world: SavedWorld): SavedWorld => run(readWorld(run(writeWorld(world))));
const wrap = (scene: SceneDesc): SavedWorld => ({ title: 'A world', scene, origin: null, still: false });

const aligned = (a: Quat, b: Quat): Quat => (a.reduce((sum, x, i) => sum + x * b[i]!, 0) < 0 ? (b.map((x) => -x) as Quat) : b);

/** The largest difference between two descriptions; anything but numbers has to be equal. Undefined and a default are the same. */
function difference(a: unknown, b: unknown, path = ''): number {
  if (typeof a === 'number' && typeof b === 'number') return a === b ? 0 : Math.abs(a - b) / Math.max(1, Math.abs(a));
  if (ArrayBuffer.isView(a) || Array.isArray(a)) {
    const x = a as ArrayLike<unknown>;
    let y = b as ArrayLike<unknown>;
    // Turning by q and by -q is the same.
    if (/\.(rot|frame[AB])$/.test(path)) y = aligned(a as Quat, b as Quat);
    expect(y?.length, path).toBe(x.length);
    let worst = 0;
    for (let i = 0; i < x.length; i++) worst = Math.max(worst, difference(x[i], y[i], `${path}[${i}]`));
    return worst;
  }
  if (a && typeof a === 'object') return Math.max(0, ...Object.entries(a).filter(([k, v]) => v !== undefined && k !== 'material').map(([k, v]) => difference(v, (b as Record<string, unknown>)[k], `${path}.${k}`)));
  expect(b, path).toBe(a);
  return 0;
}

describe('saved worlds', () => {
  it.each(SCENES.map((s) => s.id))('bring the scene "%s" back', (id) => {
    const before = build(id);
    const { scene, title, origin } = trip(wrap(before));
    // What belongs to a body stays in its order, but the bodies may have been mixed.
    before.colliders.sort((a, b) => a.body - b.body);
    before.visuals.sort((a, b) => a.body - b.body);
    expect(title).toBe('A world');
    expect(origin).toBeNull();
    expect(() => validateScene(scene)).not.toThrow();
    for (const key of ['bodies', 'colliders', 'visuals', 'joints', 'springs', 'surfaces', 'camera'] as const) {
      expect(difference(before[key], scene[key], key), key).toBeLessThan(key === 'bodies' ? 5e-4 : 5e-5);
    }
    expect({ ...DEFAULT_PARAMS, ...scene.params }).toEqual({ ...DEFAULT_PARAMS, ...before.params });
    // Only materials in use are saved, under new numbers, and with colours in 256 steps.
    const painted = (list: readonly { material: number; radius?: number }[], now: readonly { material: number }[]): void => list.forEach((x, i) => {
      if (x.radius !== 0) expect(difference(before.materials[x.material], scene.materials[now[i]!.material])).toBeLessThan(0.0021);
    });
    painted(before.visuals, scene.visuals);
    painted(before.springs, scene.springs);
    painted(before.surfaces, scene.surfaces);
    before.tets.forEach((t, i) => {
      expect(scene.tets[i]!.bodies).toEqual(t.bodies);
      expect(difference(t.bodies.map((b) => before.bodies[b]!.pos), scene.tets[i]!.rest)).toBeLessThan(1e-6);
    });
    expect([scene.follow, scene.spawnHeadroom]).toEqual([before.follow, before.spawnHeadroom]);
  });

  it('lose nothing when they are saved again and again', () => {
    const once = trip(wrap(build('rover')));
    let again = once;
    for (let i = 0; i < 5; i++) again = trip(again);
    expect(difference(once.scene, again.scene)).toBeLessThan(5e-4);
  });

  it('keep motion, broken strengths, the script and its place in time', () => {
    const scene = build('trebuchet');
    const rng = createRng(5);
    for (const b of scene.bodies) {
      if (b.motion !== 'dynamic') continue;
      const q = [0, 0, 0, 0].map(() => rng.range(-1, 1)), l = Math.hypot(...q);
      b.rot = q.map((x) => x / l) as typeof b.rot;
      b.linVel = [rng.range(-30, 30), rng.range(-30, 30), 0];
      b.angVel = [0, rng.range(-9, 9), 0];
    }
    const origin = { scene: 'trebuchet', options: { a: 1.5 }, tick: 1234, bodies: scene.bodies.map((_, i) => (i % 3 ? i : -1)), joints: scene.joints.map((_, i) => i), memory: '[]' };
    const back = trip({ title: '\u201cEin W\u00fcrfel\u201d \u2603', scene, origin, still: true });
    expect(back.title).toBe('\u201cEin W\u00fcrfel\u201d \u2603');
    expect(back.still).toBe(true);
    expect(difference(origin, back.origin)).toBe(0);
    scene.bodies.forEach((b, i) => {
      const now = back.scene.bodies[i]!;
      expect(difference(b.rot, aligned(b.rot, now.rot))).toBeLessThan(5e-5);
      expect(difference([b.linVel, b.angVel], [now.linVel, now.angVel])).toBeLessThan(5e-4);
    });
  });

  it('fit into a link when they are small', async () => {
    const file = await encodeWorld(wrap(build('stack')));
    const text = toLinkText(file);
    expect(text).toMatch(/^[\w-]+$/);
    expect(text.length).toBeLessThan(700);
    expect(difference((await decodeWorld(fromLinkText(text))).scene, trip(wrap(build('stack'))).scene)).toBe(0);
  });
});

const wedgeCorners: Vec3[] = [[-1, 0, -1], [1, 0, -1], [-1, 1, -1], [-1, 0, 1], [1, 0, 1], [-1, 1, 1]];
const pebble = (seed: number, corners = 30): Vec3[] => {
  const rng = createRng(seed);
  return Array.from({ length: corners }, () => v3.scale(v3.normalize([rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)]), rng.range(0.9, 1)));
};
/** A world of these hulls as they are, right or wrong. */
const hulls = (...list: Vec3[][]): SceneDesc => {
  const b = new SceneBuilder();
  // Without a mass, which nobody could work out for the wrong ones.
  for (const _ of list) b.box([1, 1, 1], { at: [0, 0, 0], motion: 'kinematic' });
  const scene = b.build();
  list.forEach((points, i) => { scene.colliders[i]!.shape = { type: 'hull', points }; });
  return scene;
};

const stones = (): SceneDesc => {
  const b = new SceneBuilder();
  for (const k of [1, 2, 3]) b.hull(pebble(k, 6 * k), { at: [k, 0, 0] });
  b.hull(wedgeCorners, { at: [0, 0, 0] });
  b.cylinder(1, 1, { at: [0, 3, 0] });
  return b.build();
};

describe('cylinders and hulls in a file', () => {
  const b = new SceneBuilder();
  b.ground();
  b.cylinder(0.3, 0.1, { at: [0, 1, 0] });
  b.compound([{ shape: { type: 'cylinder', radius: 0.1, halfLength: 0.5 } }, { ...placedHull(wedgeCorners), pos: [0, 0.5, 0] }], { at: [1, 1, 0] });
  for (let i = 0; i < 20; i++) b.hull(pebble(i), { at: [i, 3, 0], rot: quat.normalize([1, i, 2, 5]) });
  b.hull(wedgeCorners, { at: [0, 5, 0], motion: 'static' });
  const scene = b.build();

  it('come back as they were', () => {
    const { scene: now } = trip(wrap(scene));
    expect(() => validateScene(now)).not.toThrow();
    for (const key of ['bodies', 'colliders', 'visuals'] as const) expect(difference(scene[key], now[key], key), key).toBeLessThan(key === 'bodies' ? 5e-4 : 1e-5);
    expect(difference(now.colliders, trip(wrap(now)).scene.colliders)).toBe(0);
    // One object, so that its faces are found once.
    const [collider, visual] = [now.colliders.at(-1)!.shape, now.visuals.at(-1)!.shape];
    expect(collider.type === 'hull' && visual.type === 'hull' && collider.points === visual.points).toBe(true);
  });

  it('are what pages from before them cannot open, and nothing else is', async () => {
    expect((await encodeWorld(wrap(scene)))[4]).toBe(3);
    const only = new SceneBuilder();
    only.cylinder(1, 1, { at: [0, 0, 0] });
    expect((await encodeWorld(wrap(only.build())))[4]).toBe(3);
    // Cylinders that are only drawn have been there from the start.
    const drawn = build('walker');
    expect(drawn.visuals.some((v) => v.shape.type === 'cylinder')).toBe(true);
    expect((await encodeWorld(wrap(drawn)))[4]).toBe(1);
  });

  it('are refused, or made sound, when they are not what they claim to be', () => {
    const good = placedHull(wedgeCorners).shape.points, opened = (points: Vec3[]): Vec3[] | string => {
      try {
        const { shape } = run(readWorld(run(writeWorld(wrap(hulls(points)))))).scene.colliders[0]!;
        return shape.type === 'hull' ? shape.points : shape.type;
      } catch (e) {
        expect(e).toBeInstanceOf(WorldFormatError);
        return (e as Error).message;
      }
    };
    expect(opened(good)).toHaveLength(6);
    // Twice the same, a point inside, and one within a face.
    for (const extra of [good[2]!, [0, 0, 0], v3.scale(v3.add(good[0]!, good[4]!), 0.5)] as Vec3[]) expect(opened([...good, extra])).toEqual(opened(good));
    const refused: [string, Vec3[]][] = [
      ['flat', [[-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1]]],
      ['on a line', [[-1, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 0, 0]]],
      ['a point', Array.from({ length: 8 }, (): Vec3 => [0, 0, 0])],
      ['three corners', good.slice(0, 3)],
      ['33 corners', pebble(1, 33)],
      ['no number', good.map((p, i): Vec3 => (i === 2 ? [NaN, 0, 0] : p))],
      ['endless', good.map((p, i): Vec3 => (i === 2 ? [Infinity, 0, 0] : p))],
      ['around another place', good.map((p) => v3.add(p, [0.01, 0, 0]))],
      ['along other axes', good.map((p) => quat.rotate(quat.fromAxisAngle([0, 0, 1], 0.3), p))],
      ['too small to have a mass', good.map((p) => v3.scale(p, 1e-6))],
    ];
    for (const [what, points] of refused) expect(opened(points), what).toMatch(/damaged/);
  });

  it('take time in proportion, a slice at a time, and only so many of them', async () => {
    const many = Array.from({ length: 1500 }, (_, i) => pebble(i, 32).map((p, k): Vec3 => [p[0], p[1] * (k % 2 ? 1 : 1e-4), p[2]]));
    const job = readWorld(run(writeWorld(wrap(hulls(...many.map((p) => placedHull(p).shape.points)))))), start = performance.now();
    let longest = 0, before = start;
    for (;;) {
      const { done } = job.next(), now = performance.now();
      longest = Math.max(longest, now - before);
      before = now;
      if (done) break;
    }
    console.log(`1500 hulls: ${(before - start).toFixed(0)} ms, the longest slice ${longest.toFixed(0)} ms`);
    expect(before - start).toBeLessThan(20_000);
    const shape = placedHull(wedgeCorners).shape.points, crowd = Array.from({ length: MOST.hulls + 1 }, (_, i) => shape.map((p) => v3.scale(p, 1 + i / 1000)));
    expect(() => trip(wrap(hulls(...crowd)))).toThrow(/4,096 different hulls/);
    // The same one over and over is one.
    expect(trip(wrap(hulls(...crowd.map(() => shape)))).scene.colliders).toHaveLength(MOST.hulls + 1);
  }, 60_000);
});

describe('a file from a stranger', () => {
  let file: Uint8Array<ArrayBuffer>;
  beforeAll(async () => { file = await encodeWorld(wrap(build('rover'))); });
  const message = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> => {
    try {
      await decodeWorld(bytes);
    } catch (e) {
      expect(e).toBeInstanceOf(WorldFormatError);
      return (e as Error).message;
    }
    return 'opened';
  };
  const edited = (edit: (bytes: Uint8Array) => void): Uint8Array<ArrayBuffer> => { const copy = file.slice(); edit(copy); return copy; };

  it('is told apart from other files', async () => {
    expect(await message(file)).toBe('opened');
    expect(await message(new Uint8Array())).toMatch(/not a world/);
    expect(await message(new TextEncoder().encode('{"scene":"wall"}'))).toMatch(/not a world/);
    expect(await message(edited((b) => { b[4] = 9; }))).toMatch(/newer version/);
  });

  it('is refused when it is cut short, lengthened or altered', async () => {
    for (const end of [5, 6, 20, file.length - 1]) expect(await message(file.slice(0, end)), `${end} bytes`).toMatch(/damaged/);
    expect(await message(edited((b) => { b[file.length >> 1]! ^= 4; }))).toMatch(/damaged/);
    const longer = new Uint8Array(file.length + 3);
    longer.set(file);
    expect(await message(longer)).toMatch(/damaged/);
    expect(() => fromLinkText('a*b')).toThrow(/link is incomplete/);
  });

  it('cannot fill the memory by unpacking to more than it should', async () => {
    const zeros = new Blob(Array.from({ length: 130 }, () => new Uint8Array(2 ** 20)));
    const bomb = new Uint8Array(await new Response(zeros.stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const wrapped = new Uint8Array(bomb.length + 5);
    wrapped.set(file.subarray(0, 5));
    wrapped.set(bomb, 5);
    expect(wrapped.length).toBeLessThan(200_000);
    expect(await message(wrapped)).toMatch(/too large/);
  });

  it('is either refused or sound, whatever its bytes are', () => {
    const rng = createRng(77);
    const samples = ['rover', 'ragdolls', 'jelly', 'curtain', 'tensegrity', 'stones'].map((id) => {
      const scene = id === 'stones' ? stones() : build(id);
      return run(writeWorld({ title: id, scene, origin: { scene: id, options: { n: 1 }, tick: 9, bodies: scene.bodies.map((_, i) => i), joints: scene.joints.map((_, i) => i), memory: '[]' }, still: true }));
    });
    let opened = 0;
    for (let round = 0; round < 1500; round++) {
      const bytes = samples[round % samples.length]!.slice();
      // Mostly near the beginning, where the tables and the counts are.
      const reach = rng.next() < 0.7 ? Math.min(400, bytes.length) : bytes.length;
      for (let n = 1 + Math.floor(rng.next() * 3); n > 0; n--) bytes[Math.floor(rng.next() * reach)] = Math.floor(rng.next() * 256);
      const cut = rng.next() < 0.1 ? bytes.subarray(0, Math.floor(rng.next() * bytes.length)) : bytes;
      let world: SavedWorld;
      try {
        world = run(readWorld(cut));
      } catch (e) {
        if (!(e instanceof WorldFormatError)) throw e;
        continue;
      }
      opened++;
      validateScene(world.scene);
      expect(world.scene.bodies.length).toBeLessThanOrEqual(MOST.bodies);
    }
    expect(opened).toBeGreaterThan(50);
  });

  it('takes no longer to refuse than to open when it claims to be enormous', () => {
    // Two million colliders in one kind of body, and no bytes for them.
    const honest = run(writeWorld(wrap(build('stack'))));
    const start = performance.now();
    for (let at = 0; at < Math.min(400, honest.length - 4); at++) {
      const bytes = honest.slice();
      bytes.set([0xff, 0xff, 0xff, 0x7f], at);
      try { run(readWorld(bytes)); } catch (e) { if (!(e instanceof WorldFormatError)) throw e; }
    }
    expect(performance.now() - start).toBeLessThan(20_000);
  });
});
