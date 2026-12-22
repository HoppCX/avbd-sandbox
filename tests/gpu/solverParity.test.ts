// The stiffness rule on both solvers. With one moving body there is no visiting order, so the f32 solver on the GPU must follow the f64
// reference step by step: same pose, same multipliers, same stiffness, including how both are carried over when the load turns.
import { afterEach, expect, test } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { fromEuler, rotate } from '../../src/math/quat.ts';
import type { AngularMode, SolverParams, Vec3 } from '../../src/scene/types.ts';
import { deviceErrors } from './helpers.ts';
import { body, boxInertia, fixed, joint, Rig, type RigScene } from './solverRig.ts';

afterEach(() => expect(deviceErrors).toEqual([]));

async function follow(angular: AngularMode, params: Partial<SolverParams>): Promise<void> {
  // The anchors start together. Closing a gap in one step takes a large rotation, which the two solvers measure differently: Eq. 20 on
  // the CPU, the exact logarithm on the GPU.
  const anchorA: Vec3 = [0, 0.1, 0], anchorB: Vec3 = [-0.1, 0.3, 0.05], rot = fromEuler(0.4, 0.3, -0.5);
  const arm = rotate(rot, anchorB);
  const scene: RigScene = {
    bodies: [fixed(), body({ pos: [anchorA[0] - arm[0], anchorA[1] - arm[1], anchorA[2] - arm[2]], rot, angVel: [2, -1, 3], mass: 5, inertia: boxInertia(5, [0.1, 0.3, 0.2]) })],
    joints: [joint(0, 1, { anchorA, anchorB, angular })],
    params: { angularDamping: 0, iterations: 6, ...params },
  };
  const cpu = new CpuWorld({
    colliders: [], visuals: [], materials: [], springs: [], tets: [], surfaces: [], camera: { target: [0, 0, 0], distance: 1, yaw: 0, pitch: 0 },
    joints: [], ...scene, params: scene.params!,
  });
  const rig = await Rig.create(scene);
  for (let step = 1; step <= 12; step++) {
    cpu.step();
    rig.step(1);
    const s = await rig.read();
    const at = `step ${step}`;
    const where = cpu.bodies.position(1);
    s.pos(1).forEach((x, c) => expect(Math.abs(x - where[c]!), `${at}, position`).toBeLessThan(2e-4));
    const rows = new Map<number, { lambda: number; k: number }>();
    cpu.visitRows((c) => { if (c.kind === 'joint') rows.set(c.row, { lambda: c.lambda, k: c.k }); });
    // Body A is fixed and its frame is the identity, so "along A's axes" and "in world axes" are the same thing here.
    const size = Math.hypot(...[0, 1, 2].map((r) => rows.get(r)!.lambda));
    for (let r = 0; r < 3; r++) {
      expect(Math.abs(s.jointF(0, 'lamLin', r) - rows.get(r)!.lambda) / size, `${at}, lambda ${r}`).toBeLessThan(0.01);
      expect(s.jointF(0, 'kLin', r) / rows.get(r)!.k, `${at}, k ${r}`).toBeCloseTo(1, 2);
    }
  }
  rig.destroy();
}

test('ball joint, one step per frame', () => follow({ type: 'free' }, {}));
test('ball joint, substeps', () => follow({ type: 'free' }, { substeps: 4, iterations: 3 }));
test('ball joint, alpha 0', () => follow({ type: 'free' }, { alpha: 0 }));
test('cone joint', () => follow({ type: 'cone', swing: 0.3, twist: [-0.2, 0.2] }, {}));
test('fixed joint', () => follow({ type: 'fixed' }, {}));
