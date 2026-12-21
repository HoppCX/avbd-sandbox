// The builder's mass properties against closed forms, and the frame conversions: whatever frame it moves a body into,
// authored points must stay where the author put them.

import { describe, expect, it } from 'vitest';
import { SceneBuilder, solidProperties, validateScene } from '../../src/scene/builder.ts';
import type { BodyDesc, Quat, SceneDesc, Vec3 } from '../../src/scene/types.ts';
import * as mat3 from '../../src/math/mat3.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';

const close = (actual: readonly number[], expected: readonly number[], digits = 9): void => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((a, i) => expect(a, `component ${i}`).toBeCloseTo(expected[i]!, digits));
};
const toWorld = (body: BodyDesc, local: Vec3): Vec3 => v3.add(body.pos, quat.rotate(body.rot, local));

/** The inertia tensor in world axes, from a body's principal moments and orientation. */
function worldTensor(body: BodyDesc): number[] {
  const r = mat3.fromQuat(body.rot);
  return [...mat3.mul(mat3.mul(r, mat3.diagonal(body.inertia)), mat3.transpose(r))];
}

const TILT: Quat = quat.fromAxisAngle(v3.normalize([1, 2, -0.5]), 0.9);

describe('mass properties', () => {
  it('box, sphere and capsule match their closed forms', () => {
    const b = new SceneBuilder();
    const box = b.box([0.5, 1, 1.5], { at: [0, 0, 0], density: 2 });
    const sphere = b.sphere(0.7, { at: [5, 0, 0], density: 3 });
    const capsule = b.capsule(0.2, 0.6, { at: [10, 0, 0], density: 5 });
    const { bodies } = b.build();

    const boxMass = 2 * 1 * 2 * 3;
    expect(bodies[box]!.mass).toBeCloseTo(boxMass, 9);
    close(bodies[box]!.inertia, [(boxMass / 12) * (4 + 9), (boxMass / 12) * (1 + 9), (boxMass / 12) * (1 + 4)]);

    const sphereMass = 3 * (4 / 3) * Math.PI * 0.7 ** 3;
    expect(bodies[sphere]!.mass).toBeCloseTo(sphereMass, 9);
    close(bodies[sphere]!.inertia, Array<number>(3).fill(0.4 * sphereMass * 0.49));

    // Cylinder of length 1.2 and two half balls whose centres of mass lie 3r/8 past its ends.
    const [r, length] = [0.2, 1.2];
    const cylinder = 5 * Math.PI * r * r * length;
    const cap = 5 * (2 / 3) * Math.PI * r ** 3;
    const capOwn = 0.4 * cap * r * r - cap * ((3 * r) / 8) ** 2;
    const across = cylinder * ((r * r) / 4 + (length * length) / 12) + 2 * (capOwn + cap * (length / 2 + (3 * r) / 8) ** 2);
    const axial = (cylinder * r * r) / 2 + 2 * 0.4 * cap * r * r;
    expect(bodies[capsule]!.mass).toBeCloseTo(cylinder + 2 * cap, 9);
    close(bodies[capsule]!.inertia, [across, axial, across]);
    expect(solidProperties({ type: 'capsule', radius: r, halfLength: 0.6 }).volume * 5).toBeCloseTo(cylinder + 2 * cap, 9);
  });

  it('two boxes that make up a larger one have exactly its mass, centre and inertia', () => {
    const b = new SceneBuilder();
    const whole = b.box([1, 0.3, 0.2], { at: [0, 2, 0], rot: TILT });
    const halves = b.compound(
      [
        { shape: { type: 'box', half: [0.25, 0.3, 0.2] }, pos: [-0.75, 0, 0] },
        { shape: { type: 'box', half: [0.75, 0.3, 0.2] }, pos: [0.25, 0, 0] },
      ],
      { at: [0, 2, 0], rot: TILT },
    );
    const { bodies } = b.build();
    expect(bodies[halves]!.mass).toBeCloseTo(bodies[whole]!.mass, 9);
    close(bodies[halves]!.pos, bodies[whole]!.pos);
    close(worldTensor(bodies[halves]!), worldTensor(bodies[whole]!));
  });

  it('puts the body at the centre of mass of unequal parts and applies the parallel axis theorem', () => {
    const b = new SceneBuilder();
    const id = b.compound(
      [
        { shape: { type: 'sphere', radius: 0.1 }, pos: [0, 0, 0] },
        { shape: { type: 'sphere', radius: 0.2 }, pos: [1, 0, 0] },
      ],
      { at: [3, 1, 0] },
    );
    const body = b.build().bodies[id]!;
    const m1 = 1000 * (4 / 3) * Math.PI * 0.001;
    const m2 = 8 * m1;
    close(body.pos, [3 + m2 / (m1 + m2), 1, 0]);
    const own = 0.4 * m1 * 0.01 + 0.4 * m2 * 0.04;
    const reduced = (m1 * m2) / (m1 + m2);
    close(body.inertia, [own, own + reduced, own + reduced]);
  });

  it('diagonalises a tilted part and keeps its corners where they were authored', () => {
    const b = new SceneBuilder();
    const half: Vec3 = [0.5, 0.2, 0.1];
    const at: Vec3 = [1, 2, 3];
    const offset: Vec3 = [0.3, -0.1, 0.4];
    const id = b.compound([{ shape: { type: 'box', half }, pos: offset, rot: TILT }], { at });
    const scene = b.build();
    const body = scene.bodies[id]!;
    const collider = scene.colliders[0]!;

    const m = 1000 * 8 * 0.5 * 0.2 * 0.1;
    close(body.inertia.slice().sort((x, y) => x - y), [(m / 3) * 0.05, (m / 3) * 0.26, (m / 3) * 0.29], 8);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const corner: Vec3 = [sx * half[0], sy * half[1], sz * half[2]];
          const authored = v3.add(at, v3.add(offset, quat.rotate(TILT, corner)));
          close(toWorld(body, v3.add(collider.pos, quat.rotate(collider.rot, corner))), authored, 8);
        }
      }
    }
    // The tensor in world axes does not depend on which principal frame was picked.
    const r = mat3.fromQuat(TILT);
    const expected = mat3.mul(mat3.mul(r, mat3.diagonal([(m / 3) * 0.05, (m / 3) * 0.26, (m / 3) * 0.29])), mat3.transpose(r));
    close(worldTensor(body), [...expected], 8);
  });

  it('scales inertia with an overriding mass', () => {
    const b = new SceneBuilder();
    const a = b.box([0.5, 0.5, 0.5], { at: [0, 1, 0] });
    const c = b.box([0.5, 0.5, 0.5], { at: [3, 1, 0], mass: 2 });
    const { bodies } = b.build();
    expect(bodies[c]!.mass).toBe(2);
    close(bodies[c]!.inertia, v3.scale(bodies[a]!.inertia, 2 / bodies[a]!.mass));
  });

  it('keeps the authored origin and axes of static and kinematic bodies', () => {
    const b = new SceneBuilder();
    b.sphere(0.1, { at: [0, 5, 0] });
    const id = b.compound([{ shape: { type: 'box', half: [0.1, 0.1, 0.1] }, pos: [2, 0, 0] }], { at: [0, 1, 0], rot: TILT, motion: 'kinematic' });
    const body = b.build().bodies[id]!;
    close(body.pos, [0, 1, 0]);
    close(body.rot, TILT);
    expect(body.mass).toBe(0);
  });

  it('gives the centre of mass the velocity a rigid motion of the author frame implies', () => {
    const b = new SceneBuilder();
    const id = b.compound([{ shape: { type: 'sphere', radius: 0.1 }, pos: [2, 0, 0] }], { at: [0, 1, 0], vel: [1, 0, 0], spin: [0, 0, 3] });
    const body = b.build().bodies[id]!;
    close(body.linVel, [1, 6, 0]);
    close(body.angVel, [0, 0, 3]);
  });
});

describe('joints and springs', () => {
  const lopsided = (b: SceneBuilder, at: Vec3): number =>
    b.compound(
      [
        { shape: { type: 'box', half: [0.4, 0.1, 0.1] } },
        { shape: { type: 'box', half: [0.1, 0.3, 0.1] }, pos: [0.4, 0.3, 0.1], rot: TILT },
      ],
      { at, rot: quat.fromAxisAngle([0, 1, 0], 0.7) },
    );

  it('anchors map back to the requested world points', () => {
    const b = new SceneBuilder();
    const first = lopsided(b, [0, 2, 0]);
    const second = lopsided(b, [2, 3, 1]);
    const at: Vec3 = [1.1, 2.4, 0.3];
    b.ball(first, second, at);
    b.spring(first, [0, 2, 0], second, [2, 3, 1], { stiffness: 50 });
    b.rope(b.anchorBody(), [0, 6, 0], second, [2, 3, 1]);
    const scene = b.build();
    const [joint] = scene.joints;
    close(toWorld(scene.bodies[first]!, joint!.anchorA), at);
    close(toWorld(scene.bodies[second]!, joint!.anchorB), at);
    const [spring, rope] = scene.springs;
    close(toWorld(scene.bodies[first]!, spring!.anchorA), [0, 2, 0]);
    close(toWorld(scene.bodies[second]!, spring!.anchorB), [2, 3, 1]);
    expect(spring!.rest).toBeCloseTo(Math.sqrt(6), 9);
    expect(rope!.rest).toBeCloseTo(Math.sqrt(4 + 9 + 1), 9);
    close(toWorld(scene.bodies[rope!.bodyA]!, rope!.anchorA), [0, 6, 0]);
  });

  it('gives both bodies the same joint frame in the world, with X along the axis', () => {
    const b = new SceneBuilder();
    const first = lopsided(b, [0, 2, 0]);
    const second = lopsided(b, [2, 3, 1]);
    const axis = v3.normalize([1, 1, -2]);
    b.hinge(first, second, [1, 2.5, 0.5], axis, { limit: [-1, 1], motor: { speed: 2, maxTorque: 5 } });
    b.cone(first, second, [1, 2.5, 0.5], [-1, 0, 0], { swing: 0.5, twist: [-0.2, 0.2] });
    const scene = b.build();
    const expected: Vec3[] = [axis, [-1, 0, 0]];
    scene.joints.forEach((joint, i) => {
      const a = quat.mul(scene.bodies[first]!.rot, joint.frameA);
      const c = quat.mul(scene.bodies[second]!.rot, joint.frameB);
      close(quat.rotate(a, [1, 0, 0]), expected[i]!);
      for (const e of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const) close(quat.rotate(a, [...e]), quat.rotate(c, [...e]));
    });
  });

  it('a jointed or sprung visual stays where it was authored', () => {
    const b = new SceneBuilder();
    const id = lopsided(b, [0, 2, 0]);
    b.visual(id, { type: 'sphere', radius: 0.05 }, { pos: [0.2, 0.3, 0.4] });
    const scene = b.build();
    const visual = scene.visuals.at(-1)!;
    close(toWorld(scene.bodies[id]!, visual.pos), b.worldPoint(id, [0.2, 0.3, 0.4]));
  });
});

describe('assemblies', () => {
  it('cloth has the structural, shear and bending springs of its grid', () => {
    const b = new SceneBuilder();
    const [nx, ny] = [7, 5];
    const cloth = b.cloth({
      origin: [0, 2, 0], u: [0.1, 0, 0], v: [0, 0, 0.1], nx, ny, mass: 3.5, radius: 0.02, stretch: 100, shear: 50, bend: 10,
      material: b.material({ color: [1, 1, 1] }), pin: (i, j) => i === 0 && j === 0,
    });
    const scene = b.build();
    expect(scene.bodies).toHaveLength(nx * ny);
    expect(scene.bodies[cloth.at(0, 0)]!.motion).toBe('static');
    expect(scene.bodies[cloth.at(1, 0)]!.mass).toBeCloseTo(0.1, 12);
    close(scene.bodies[cloth.at(3, 2)]!.pos, [0.3, 2, 0.2]);
    const structural = (nx - 1) * ny + nx * (ny - 1);
    const shear = 2 * (nx - 1) * (ny - 1);
    const bend = (nx - 2) * ny + nx * (ny - 2);
    expect(scene.springs).toHaveLength(structural + shear + bend);
    expect(scene.surfaces[0]!.triangles).toHaveLength(6 * (nx - 1) * (ny - 1));
    // Vertices of one sheet do not collide with each other.
    expect(new Set(scene.colliders.map((c) => c.family))).toEqual(new Set([cloth.family]));
    expect(cloth.family).toBeGreaterThan(0);
  });

  it('a soft box is filled by positively oriented tetrahedra that add up to its volume', () => {
    const b = new SceneBuilder();
    b.softBox({
      center: [0, 2, 0], rot: TILT, size: [0.6, 0.4, 0.2], cells: [3, 2, 1], density: 100, mu: 1e4, lambda: 2e4,
      material: b.material({ color: [1, 1, 1] }), radius: 0.02,
    });
    const scene = b.build();
    let volume = 0;
    for (const t of scene.tets) {
      const [p0, p1, p2, p3] = t.bodies.map((i) => scene.bodies[i]!.pos) as [Vec3, Vec3, Vec3, Vec3];
      const signed = v3.dot(v3.sub(p1, p0), v3.cross(v3.sub(p2, p0), v3.sub(p3, p0))) / 6;
      expect(signed).toBeGreaterThan(0);
      volume += signed;
    }
    expect(scene.tets).toHaveLength(36);
    expect(volume).toBeCloseTo(0.6 * 0.4 * 0.2, 9);
    const mass = scene.bodies.reduce((m, body) => m + body.mass, 0);
    expect(mass).toBeCloseTo(100 * 0.048, 9);
  });
});

describe('validation', () => {
  const sound = (): SceneDesc => {
    const b = new SceneBuilder();
    b.ground();
    const first = b.box([0.1, 0.1, 0.1], { at: [0, 1, 0] });
    b.ball(b.anchorBody(), first, [0, 1.1, 0]);
    return b.build();
  };

  it.each<[string, (s: SceneDesc) => void, RegExp]>([
    ['a position that is not a number', (s) => (s.bodies[1]!.pos[0] = NaN), /body 1 position/],
    ['a quaternion that is not unit length', (s) => (s.bodies[1]!.rot = [0, 0, 0, 2]), /body 1 rotation/],
    ['a dynamic body without mass', (s) => (s.bodies[1]!.mass = 0), /body 1 mass/],
    ['a collider on a body that does not exist', (s) => (s.colliders[1]!.body = 99), /collider 1 body/],
    ['a joint from a body to itself', (s) => (s.joints[0]!.bodyA = s.joints[0]!.bodyB), /joint 0/],
    ['a plane on a moving body', (s) => (s.bodies[0]!.motion = 'kinematic'), /plane/],
  ])('rejects %s', (_, spoil, message) => {
    const scene = sound();
    expect(() => validateScene(scene)).not.toThrow();
    spoil(scene);
    expect(() => validateScene(scene)).toThrow(message);
  });

  it('refuses to build a dynamic body with nothing in it', () => {
    expect(() => new SceneBuilder().compound([], { at: [0, 0, 0] })).toThrow(/mass/);
  });
});
