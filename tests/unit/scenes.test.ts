// Every scene of the catalog must build a sound description at any setting of its options, start without interpenetration,
// and reproduce the counts of the figure it names.

import { describe, expect, it } from 'vitest';
import { validateScene } from '../../src/scene/builder.ts';
import { SCENES, defaultOptions, findScene } from '../../src/scene/catalog.ts';
import type { SceneDef, SceneDesc, SceneRuntime } from '../../src/scene/types.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import { deepestOverlap } from './scenes-overlap.ts';

/** Body counts are capped so that the largest settings stay quick to build and check. */
const COUNT_CAP = 12_000;
/** The default contact slop, with a little room for rounding. */
const SLOP = 0.0021;

type Setting = 'default' | 'min' | 'max';

function options(def: SceneDef, setting: Setting): Record<string, number> {
  const values = defaultOptions(def);
  if (setting === 'default') return values;
  for (const o of def.options ?? []) {
    values[o.id] = setting === 'min' ? o.min : o.id === 'count' ? Math.min(o.max, COUNT_CAP) : o.max;
  }
  return values;
}

const cache = new Map<string, SceneDesc>();
function build(id: string, overrides: Record<string, number> = {}): SceneDesc {
  const key = `${id} ${JSON.stringify(overrides)}`;
  let scene = cache.get(key);
  if (!scene) {
    const def = findScene(id)!;
    scene = def.build({ ...defaultOptions(def), ...overrides });
    cache.set(key, scene);
  }
  return scene;
}

const isDynamic = (scene: SceneDesc, body: number): boolean => scene.bodies[body]!.motion === 'dynamic';
const isParticle = (scene: SceneDesc, body: number): boolean => isDynamic(scene, body) && scene.bodies[body]!.inertia.every((i) => i === 0);
const dynamicCount = (scene: SceneDesc): number => scene.bodies.filter((b) => b.motion === 'dynamic').length;

describe('catalog', () => {
  it('lists distinct scenes with complete descriptions', () => {
    expect(SCENES.length).toBeGreaterThanOrEqual(24);
    expect(new Set(SCENES.map((s) => s.id)).size).toBe(SCENES.length);
    expect(new Set(SCENES.map((s) => s.title)).size).toBe(SCENES.length);
    for (const s of SCENES) {
      expect(findScene(s.id)).toBe(s);
      expect(s.title.length).toBeGreaterThan(0);
      expect(s.caption.length).toBeGreaterThan(20);
      if (s.category === 'paper') expect(s.figure).toMatch(/^Fig\. \d+/);
      for (const o of s.options ?? []) {
        expect(o.min, `${s.id}.${o.id}`).toBeLessThan(o.max);
        expect(o.value, `${s.id}.${o.id}`).toBeGreaterThanOrEqual(o.min);
        expect(o.value, `${s.id}.${o.id}`).toBeLessThanOrEqual(o.max);
      }
      expect(Object.keys(defaultOptions(s))).toEqual((s.options ?? []).map((o) => o.id));
    }
    expect(findScene('no such scene')).toBeUndefined();
  });

  it('covers every figure with a scene of its own', () => {
    const figures = SCENES.flatMap((s) => s.figure ?? []);
    for (const n of [1, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14]) expect(figures).toContain(`Fig. ${n}`);
  });
});

describe.each(SCENES.map((s) => [s.id, s] as const))('scene %s', (_id, def) => {
  it.each(['default', 'min', 'max'] as const)('builds a sound, interpenetration-free description at %s options', (setting) => {
    const scene = def.build(options(def, setting));
    expect(() => validateScene(scene)).not.toThrow();
    // What moves on a plate of one's own is up to its owner.
    if (def.category !== 'own') expect(dynamicCount(scene)).toBeGreaterThan(0);

    for (const b of scene.bodies) {
      if (b.motion !== 'dynamic') continue;
      expect(b.mass).toBeGreaterThan(0);
      // Principal moments of a real solid obey the triangle inequality.
      const [a, c, d] = [...b.inertia].sort((x, y) => x - y);
      expect(d!).toBeLessThanOrEqual((a! + c!) * (1 + 1e-9));
      expect(b.pos[1]).toBeGreaterThan(0);
    }
    for (const c of scene.colliders) {
      const s = c.shape;
      const sizes = s.type === 'box' ? s.half : s.type === 'sphere' ? [s.radius] : s.type === 'capsule' ? [s.radius, s.halfLength] : [1];
      for (const size of sizes) expect(size).toBeGreaterThan(0);
    }

    // Joints that hold all three translations must be satisfied in the built pose.
    let jointError = 0;
    for (const j of scene.joints) {
      if (!j.linear.every(Boolean)) continue;
      const a = scene.bodies[j.bodyA]!;
      const b = scene.bodies[j.bodyB]!;
      const gap = v3.distance(v3.add(a.pos, quat.rotate(a.rot, j.anchorA)), v3.add(b.pos, quat.rotate(b.rot, j.anchorB)));
      jointError = Math.max(jointError, gap);
    }
    expect(jointError).toBeLessThan(1e-6);

    const worst = deepestOverlap(scene);
    expect(worst.depth, `bodies ${worst.a} and ${worst.b} overlap`).toBeLessThanOrEqual(SLOP);
  });

  it('runs its script without referring to anything that does not exist', () => {
    const scene = def.build(options(def, 'default'));
    if (!scene.update) return;
    let tick = 0;
    const input = { x: 0, y: 0, action: false, right: { x: 0, y: 0 } };
    const body = (i: number): void => {
      expect(scene.bodies[i]).toBeDefined();
    };
    const runtime: SceneRuntime = {
      get tick() {
        return tick;
      },
      get time() {
        return tick / 60;
      },
      input,
      setWind: (v) => expect(v.every(Number.isFinite)).toBe(true),
      setBodyVelocity: (i, v, w) => {
        body(i);
        expect([...v, ...(w ?? [])].every(Number.isFinite)).toBe(true);
      },
      setMotorSpeed: (i, speed) => {
        const angular = scene.joints[i]?.angular;
        expect(angular?.type === 'hinge' && angular.motor !== undefined).toBe(true);
        expect(Number.isFinite(speed)).toBe(true);
      },
      setReelSpeed: (i, speed) => {
        expect(scene.springs[i]?.mode).toMatch(/^(rope|rod)$/);
        expect(Number.isFinite(speed)).toBe(true);
      },
      grip: (hold, holder, spec) => {
        body(holder);
        expect(scene.memory).toContain(hold);
        expect([...spec.at, ...spec.direction, spec.reach, spec.strength].every(Number.isFinite)).toBe(true);
      },
      release: (hold) => expect(scene.memory).toContain(hold),
      spawn: (s) => {
        expect([...s.pos, ...(s.linVel ?? [])].every(Number.isFinite)).toBe(true);
      },
      field: (e) => {
        expect([...e.center, e.radius, e.strength, ...(e.direction ?? [])].every(Number.isFinite)).toBe(true);
        expect(e.radius).toBeGreaterThan(0);
      },
    };
    for (; tick < 600; tick++) {
      input.action = tick % 100 < 5;
      input.x = tick < 300 ? 1 : -1;
      input.y = tick < 450 ? 1 : 0;
      input.right.x = tick % 200 < 100 ? 1 : -1;
      input.right.y = tick % 300 < 150 ? 1 : -1;
      scene.update(runtime);
    }
  });
});

describe('input', () => {
  it.each(SCENES.map((s) => [s.id, s] as const))('%s declares exactly the keys its script reads', (_id, def) => {
    const read = new Set<string>();
    const input = {
      get x() {
        read.add('a').add('d');
        return 0;
      },
      get y() {
        read.add('w').add('s');
        return 0;
      },
      get action() {
        read.add(' ');
        return false;
      },
      right: {
        get x() {
          read.add('arrowleft').add('arrowright');
          return 0;
        },
        get y() {
          read.add('arrowup').add('arrowdown');
          return 0;
        },
      },
    };
    const nothing = (): void => {};
    build(def.id).update?.({ time: 0, tick: 0, input, setBodyVelocity: nothing, setMotorSpeed: nothing, spawn: nothing, field: nothing, setWind: nothing });
    expect([...read].sort()).toEqual([...(def.keys ?? [])].sort());
  });
});

describe('figure set-ups', () => {
  it('flag: 1,500 vertices and about 6,000 springs on a pole of 20 segments, tied at two points', () => {
    const scene = build('flag');
    const vertices = scene.bodies.filter((_, i) => isParticle(scene, i));
    expect(vertices).toHaveLength(1500);
    expect(scene.springs.length).toBeGreaterThan(5800);
    expect(scene.springs.length).toBeLessThan(6200);
    const segments = scene.bodies.filter((b, i) => isDynamic(scene, i) && !isParticle(scene, i) && b.pos[0] === 0);
    expect(segments).toHaveLength(20);
    // The attachments are hard; the pole joints have hard sockets and, above the foot, angular springs.
    const attachments = scene.joints.filter((j) => isParticle(scene, j.bodyB));
    expect(attachments).toHaveLength(2);
    for (const j of attachments) expect(j.linearStiffness).toBe(Infinity);
    const poles = scene.joints.filter((j) => !isParticle(scene, j.bodyB));
    expect(poles).toHaveLength(20);
    expect(poles.filter((j) => Number.isFinite(j.angularStiffness))).toHaveLength(19);
  });

  it('pendulum: 50 links under a weight 50,000 times heavier than one of them', () => {
    const scene = build('pendulum');
    const masses = scene.bodies.filter((b) => b.motion === 'dynamic').map((b) => b.mass);
    expect(masses).toHaveLength(51);
    expect(Math.max(...masses) / Math.min(...masses)).toBeCloseTo(50_000, 0);
    expect(scene.joints).toHaveLength(51);
  });

  it('heavy balls and chain: a chain of 50 bodies between two balls', () => {
    const scene = build('chains');
    const dynamic = scene.bodies.filter((b) => b.motion === 'dynamic');
    expect(dynamic).toHaveLength(52);
    const heavy = dynamic.filter((b) => b.mass > 100);
    expect(heavy).toHaveLength(2);
  });

  it('springs: the option is the ratio of the stiffest spring to the softest', () => {
    for (const ratio of [1, 500, 10_000]) {
      const stiffness = build('springs', { ratio }).springs.map((s) => s.stiffness);
      expect(Math.max(...stiffness) / Math.min(...stiffness)).toBeCloseTo(ratio, 3);
    }
  });

  it('friction: blocks of graded friction on one floor, all at the same speed', () => {
    const scene = build('friction');
    const blocks = scene.colliders.filter((c) => isDynamic(scene, c.body));
    const friction = blocks.map((c) => c.frictionDynamic);
    expect(new Set(friction).size).toBe(blocks.length);
    const speeds = new Set(scene.bodies.filter((b) => b.motion === 'dynamic').map((b) => v3.length(b.linVel).toFixed(6)));
    expect(speeds.size).toBe(1);
  });

  it('rain on a sheet: 10,000 cloth vertices and the requested number of jointed bodies', () => {
    const scene = build('clothrain');
    let particles = 0;
    scene.bodies.forEach((b, i) => {
      if (isParticle(scene, i) || (b.motion === 'static' && b.inertia.every((x) => x === 0) && b.pos[1] > 1)) particles++;
    });
    expect(particles).toBe(10_000);
    expect(scene.bodies.filter((b) => b.motion === 'dynamic' && b.inertia[0] > 0)).toHaveLength(2000);
    expect(scene.joints).toHaveLength(1600);
  });

  it.each([
    ['pile', 2000],
    ['pile', 9000],
    ['piles', 2000],
    ['piles', 9000],
    ['stress', 1000],
    ['stress', 9000],
    ['avalanche', 500],
  ] as const)('%s holds about the requested %i bodies', (id, count) => {
    const bodies = dynamicCount(build(id, { count }));
    expect(bodies).toBeGreaterThan(count * 0.95);
    expect(bodies).toBeLessThan(count * 1.05);
  });

  it('brick wall: every weld can break and leaves its bricks able to touch', () => {
    const scene = build('wall');
    expect(scene.joints.length).toBeGreaterThan(500);
    for (const j of scene.joints) {
      expect(Number.isFinite(j.breakForce)).toBe(true);
      expect(j.collide).toBe(true);
    }
  });

  it('chain mail: no joints or springs, only contact', () => {
    const scene = build('chainmail');
    expect(scene.joints).toHaveLength(0);
    expect(scene.springs).toHaveLength(0);
    expect(scene.bodies.filter((b) => b.motion === 'static' && b.pos[1] > 1)).toHaveLength(4);
  });
});
