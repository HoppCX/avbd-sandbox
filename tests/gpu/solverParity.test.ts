// The stiffness rule on both solvers. With one moving body there is no visiting order, so the f32 solver on the GPU must follow the f64
// reference step by step: same pose, same multipliers, same stiffness, including how both are carried over when the load turns.
import { afterEach, expect, test } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { fromEuler, rotate } from '../../src/math/quat.ts';
import type { JointDesc, SolverParams, SpringDesc, Vec3 } from '../../src/scene/types.ts';
import { deviceErrors } from './helpers.ts';
import { body, boxInertia, fixed, joint, Rig, spring, type RigScene } from './solverRig.ts';

afterEach(() => expect(deviceErrors).toEqual([]));

/** What the CPU solver knows about a link and does not show. */
interface Load { mass: number; meanForce: number; meanTorque?: number }
const loads = (w: CpuWorld): { joints: Load[]; springs: Load[] } => w as unknown as { joints: Load[]; springs: Load[] };

const reference = (scene: RigScene): CpuWorld => new CpuWorld({
  colliders: [], visuals: [], materials: [], springs: [], tets: [], surfaces: [], camera: { target: [0, 0, 0], distance: 1, yaw: 0, pitch: 0 },
  joints: [], ...scene, params: scene.params!,
}, {}, { order: 'color' });

/** Relative difference, for numbers that are never meant to be zero. */
const same = (gpu: number, cpu: number, what: string, within = 0.01): void => expect(Math.abs(gpu / cpu - 1), `${what}: ${gpu} on the GPU, ${cpu} on the CPU`).toBeLessThan(within);

async function follow(joints: Partial<JointDesc>, params: Partial<SolverParams>, gap: Vec3 = [0, 0, 0]): Promise<void> {
  const anchorA: Vec3 = [0, 0.1, 0], anchorB: Vec3 = [-0.1, 0.3, 0.05], rot = fromEuler(0.4, 0.3, -0.5);
  const arm = rotate(rot, anchorB);
  const scene: RigScene = {
    bodies: [fixed(), body({ pos: [anchorA[0] - arm[0] + gap[0], anchorA[1] - arm[1] + gap[1], anchorA[2] - arm[2] + gap[2]], rot, angVel: [2, -1, 3], mass: 5, inertia: boxInertia(5, [0.1, 0.3, 0.2]) })],
    joints: [joint(0, 1, { anchorA, anchorB, ...joints })],
    params: { angularDamping: 0, iterations: 6, ...params },
  };
  const cpu = reference(scene);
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
    const linear = [0, 1, 2].filter((r) => rows.has(r));
    const size = Math.hypot(...linear.map((r) => rows.get(r)!.lambda));
    for (const r of linear) {
      expect(Math.abs(s.jointF(0, 'lamLin', r) - rows.get(r)!.lambda) / size, `${at}, lambda ${r}`).toBeLessThan(0.01);
      expect(s.jointF(0, 'kLin', r) / rows.get(r)!.k, `${at}, k ${r}`).toBeCloseTo(1, 2);
    }
    for (const r of [3, 4, 5]) if (rows.has(r)) expect(s.jointF(0, 'kAng', r - 3) / rows.get(r)!.k, `${at}, k ${r}`).toBeCloseTo(1, 2);
    const load = loads(cpu).joints[0]!;
    same(s.jointF(0, 'mass'), 5, 'mass', 1e-6);
    same(s.jointF(0, 'stiffLin'), load.meanForce, `${at}, mean force`);
    if (load.meanTorque! > 0.01) same(s.jointF(0, 'stiffAng'), load.meanTorque!, `${at}, mean torque`);
  }
  rig.destroy();
}

test('ball joint, one step per frame', () => follow({ angular: { type: 'free' } }, {}));
test('ball joint, substeps', () => follow({ angular: { type: 'free' } }, { substeps: 4, iterations: 3 }));
test('ball joint, alpha 0', () => follow({ angular: { type: 'free' } }, { alpha: 0 }));
// Repaired at 5 m/s and no faster.
test('ball joint, 0.4 m apart', () => follow({ angular: { type: 'free' } }, {}, [0.3, 0.2, -0.17]));
test('cone joint', () => follow({ angular: { type: 'cone', swing: 0.3, twist: [-0.2, 0.2] } }, {}));
test('fixed joint', () => follow({ angular: { type: 'fixed' } }, {}));
test('slider', () => follow({ angular: { type: 'fixed' }, linear: [false, true, true] }, {}));

for (const mode of ['rope', 'rod'] as const) {
  test(`${mode}: stiffness, tension and its mean`, async () => {
    const link: Partial<SpringDesc> = { mode, stiffness: Infinity, anchorA: [0, 0.1, 0], anchorB: [0.1, 0.2, 0], rest: 1 };
    const scene: RigScene = {
      bodies: [fixed(), body({ pos: [0.6, -0.95, 0], angVel: [1, 0, 2], linVel: [1, 0, 1], mass: 3 })], springs: [spring(0, 1, link)],
      params: { angularDamping: 0, iterations: 6 },
    };
    const cpu = reference(scene);
    const rig = await Rig.create(scene);
    for (let step = 1; step <= 40; step++) {
      cpu.step();
      rig.step(1);
      const s = await rig.read();
      let row = { lambda: 0, k: 0 };
      cpu.visitRows((r) => { row = { lambda: r.lambda, k: r.k }; });
      cpu.bodies.position(1).forEach((x, c) => expect(Math.abs(x - s.pos(1)[c]!), `step ${step}, position`).toBeLessThan(1e-3));
      expect(Math.abs(s.springF(0, 'lambda') - row.lambda), `step ${step}, tension`).toBeLessThan(0.02 * 3 * 9.81);
      same(s.springF(0, 'k'), row.k, `step ${step}, k`, 0.02);
      same(s.springF(0, 'stiffness'), 3, 'mass', 1e-6);
      same(s.springF(0, 'damping'), loads(cpu).springs[0]!.meanForce, `step ${step}, mean tension`, 0.02);
    }
    rig.destroy();
  });
}

// Several moving bodies, visited colour by colour on both solvers.
test('a loaded chain with a rope at its end', async () => {
  const links = 5, half = 0.1;
  const scene: RigScene = {
    bodies: [
      fixed(),
      ...Array.from({ length: links }, (_, i) => body({ pos: [half * (2 * i + 1), 0, 0], mass: 0.1, inertia: boxInertia(0.1, [half, 0.02, 0.02]) })),
      body({ pos: [2 * half * links + 0.5, 0, 0], mass: 100, inertia: [4, 4, 4] }),
    ],
    joints: Array.from({ length: links }, (_, i) => joint(i, i + 1, { anchorA: i === 0 ? [0, 0, 0] : [half, 0, 0], anchorB: [-half, 0, 0] })),
    springs: [spring(links, links + 1, { mode: 'rope', stiffness: Infinity, anchorA: [half, 0, 0], anchorB: [-0.2, 0, 0], rest: 0.3 })],
    params: { angularDamping: 0, iterations: 10 },
  };
  const cpu = reference(scene);
  const rig = await Rig.create(scene);
  for (let i = 0; i < links; i++) same((await rig.read()).jointF(i, 'mass'), 100 + 0.1 * (links - i), `mass on joint ${i}`, 1e-6);
  for (let step = 1; step <= 60; step++) {
    cpu.step();
    rig.step(1);
    if (step % 10 !== 0) continue;
    const s = await rig.read();
    for (let b = 1; b <= links + 1; b++) cpu.bodies.position(b).forEach((x, c) => expect(Math.abs(x - s.pos(b)[c]!), `step ${step}, body ${b}`).toBeLessThan(5e-3));
    for (let i = 0; i < links; i++) same(s.jointF(i, 'stiffLin'), loads(cpu).joints[i]!.meanForce, `step ${step}, mean force on joint ${i}`, 0.02);
    same(s.springF(0, 'damping'), loads(cpu).springs[0]!.meanForce, `step ${step}, mean tension`, 0.02);
  }
  rig.destroy();
});
