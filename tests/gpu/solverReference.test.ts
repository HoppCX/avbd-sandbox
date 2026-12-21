import { afterEach, expect, test } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { fromAxisAngle } from '../../src/math/quat.ts';
import type { Quat, Vec3 } from '../../src/scene/types.ts';
import { deviceErrors } from './helpers.ts';
import { body, boxInertia, fixed, joint, particle, Rig, spring, type RigScene } from './solverRig.ts';

// The same scene on the f64 reference and on the GPU. The two sweep the bodies in different orders, so before convergence they
// differ. Both are therefore measured against the converged reference: the GPU, in f32, has to be about as close to it as the
// reference is after the same number of iterations. Stiff springs converge slowly on both (Eq. 16 ramps them up gradually).

afterEach(() => expect(deviceErrors).toEqual([]));

const CONVERGED = 1000;

async function compare(scene: RigScene, ticks: number): Promise<void> {
  const params = { iterations: 40, angularDamping: 0, ...scene.params };
  const reference = (iterations: number): CpuWorld => new CpuWorld({
    colliders: [], visuals: [], materials: [], joints: [], springs: [], tets: [], surfaces: [],
    camera: { target: [0, 0, 0], distance: 1, yaw: 0, pitch: 0 }, ...scene, params: { ...params, iterations },
  });
  const exact = reference(CONVERGED);
  const same = reference(params.iterations);
  const rig = await Rig.create({ ...scene, params });
  const count = scene.bodies.length;
  /** Largest distance in position (m) and in rotation (rad) from the converged state. */
  const error = (pos: (i: number) => ArrayLike<number>, rot: (i: number) => ArrayLike<number>): [number, number] => {
    let far = 0, turned = 0;
    for (let i = 0; i < count; i++) {
      const p = pos(i), q = rot(i);
      far = Math.max(far, Math.hypot(...exact.bodies.position(i).map((x, c) => x - p[c]!)));
      const alignment = Math.abs([0, 1, 2, 3].reduce((sum, c) => sum + q[c]! * exact.bodies.q[4 * i + c]!, 0));
      turned = Math.max(turned, 2 * Math.acos(Math.min(1, alignment)));
    }
    return [far, turned];
  };
  for (let k = 0; k < 4; k++) {
    for (let t = 0; t < ticks / 4; t++) { exact.step(); same.step(); }
    rig.step(ticks / 4);
    const s = await rig.read();
    const gpu = error((i) => s.pos(i), (i) => s.rot(i));
    const cpu = error((i) => same.bodies.position(i), (i) => same.bodies.q.slice(4 * i, 4 * i + 4));
    expect(gpu[0]).toBeLessThan(1.5 * cpu[0] + 0.005);
    expect(gpu[1]).toBeLessThan(1.5 * cpu[1] + 0.01);
  }
  rig.destroy();
}

test('swinging chain with a heavy end', () => {
  const half = 0.25;
  const turn = fromAxisAngle([0, 0, 1], Math.PI / 2); // laid out along +x
  const links = Array.from({ length: 6 }, (_, i) => body({ pos: [half * (2 * i + 1), 0, 0], rot: turn, mass: i === 5 ? 20 : 1, inertia: boxInertia(i === 5 ? 20 : 1, [0.05, half, 0.05]) }));
  return compare({
    bodies: [fixed(), ...links],
    joints: links.map((_, i) => joint(i, i + 1, { anchorA: i === 0 ? [0, 0, 0] : [0, -half, 0], anchorB: [0, half, 0] })),
  }, 40);
});

test('motorised linkage with limits', () => {
  const axis: Quat = fromAxisAngle([0, 1, 0], -Math.PI / 2);
  const hinge = (a: number, b: number, anchorA: Vec3, anchorB: Vec3, extra: object) =>
    joint(a, b, { anchorA, anchorB, frameA: axis, frameB: axis, angular: { type: 'hinge', ...extra } });
  return compare({
    bodies: [fixed(), body({ pos: [0.5, 0, 0] }), body({ pos: [1.5, 0, 0] })],
    joints: [
      hinge(0, 1, [0, 0, 0], [-0.5, 0, 0], { motor: { speed: 4, maxTorque: 40 } }),
      hinge(1, 2, [0.5, 0, 0], [-0.5, 0, 0], { limit: [-0.8, 0.3] }),
    ],
  }, 60);
});

test('spring net of particles with stiffness from soft to very stiff', () => {
  const n = 5;
  const bodies = Array.from({ length: n * n }, (_, i) => particle([(i % n) * 0.5, 0, Math.floor(i / n) * 0.5], 0.2));
  for (const corner of [0, n - 1, n * n - 1]) bodies[corner]!.motion = 'static';
  const springs = bodies.flatMap((_, i) => [
    ...(i % n < n - 1 ? [spring(i, i + 1, { rest: 0.5, stiffness: 200, damping: 1 })] : []),
    ...(i < n * (n - 1) ? [spring(i, i + n, { rest: 0.5, stiffness: 2e5 })] : []),
  ]);
  return compare({ bodies, springs }, 40);
});

test('tetrahedron in free flight under internal stress', () => {
  const corners: Vec3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const bodies = corners.map((p) => particle(p));
  bodies[1]!.linVel = [2, 0, 1];
  bodies[3]!.linVel = [0, -3, 0];
  return compare({ bodies, tets: [{ bodies: [0, 1, 2, 3], mu: 5e3, lambda: 2e4, damping: 0 }] }, 40);
});
