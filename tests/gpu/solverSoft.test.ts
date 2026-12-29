import { afterEach, expect, test } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { BF, BODY, BODY_WORDS, SF, SPRING } from '../../src/gpu/layout.ts';
import { clothBending, SceneBuilder, type Cloth, type ClothOptions } from '../../src/scene/builder.ts';
import type { BendDesc, BodyDesc, SceneDesc, TetDesc, Vec3 } from '../../src/scene/types.ts';
import { deviceErrors } from './helpers.ts';
import { fixed, particle, Rig, spring, type Snapshot } from './solverRig.ts';

afterEach(() => expect(deviceErrors).toEqual([]));

interface Block { bodies: BodyDesc[]; tets: TetDesc[]; index: (x: number, y: number, z: number) => number }

/** A grid of nx * ny * nz cubes of edge `size`, six tetrahedra each (Kuhn subdivision: all share the main diagonal). */
function block(nx: number, ny: number, nz: number, size: number, density: number, material: { mu: number; lambda: number; damping: number }): Block {
  const index = (x: number, y: number, z: number): number => x + (nx + 1) * (y + (ny + 1) * z);
  const mass = new Float64Array((nx + 1) * (ny + 1) * (nz + 1));
  const tets: TetDesc[] = [];
  const paths = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    for (const path of paths) {
      const at: Vec3 = [x, y, z];
      const v = [index(...at)];
      for (const axis of path) { at[axis]!++; v.push(index(...at)); }
      for (const i of v) mass[i]! += (density * size ** 3) / 24;
      tets.push({ bodies: v as TetDesc['bodies'], ...material });
    }
  }
  const bodies: BodyDesc[] = [];
  for (let z = 0; z <= nz; z++) for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) {
    bodies.push(particle([x * size, y * size, z * size], mass[index(x, y, z)]!));
  }
  return { bodies, tets, index };
}

function volumes(s: Snapshot, tets: readonly TetDesc[]): number[] {
  return tets.map(({ bodies: [a, b, c, d] }) => {
    const o = s.pos(a), e = [b, c, d].map((i) => s.pos(i).map((x, k) => x - o[k]!) as Vec3) as [Vec3, Vec3, Vec3];
    return (e[0][0] * (e[1][1] * e[2][2] - e[1][2] * e[2][1]) - e[0][1] * (e[1][0] * e[2][2] - e[1][2] * e[2][0]) + e[0][2] * (e[1][0] * e[2][1] - e[1][1] * e[2][0])) / 6;
  });
}
const mean = (n: number, of: (i: number) => Vec3): Vec3 => {
  const c: Vec3 = [0, 0, 0];
  for (let i = 0; i < n; i++) of(i).forEach((x, k) => { c[k]! += x / n; });
  return c;
};

test('a soft cube standing on a fixed base sags, keeps its volume and never inverts', async () => {
  const { bodies, tets, index } = block(2, 2, 2, 0.25, 1000, { mu: 6e4, lambda: 6e5, damping: 0.01 });
  for (let x = 0; x <= 2; x++) for (let z = 0; z <= 2; z++) bodies[index(x, 0, z)]!.motion = 'static';
  const rig = await Rig.create({ bodies, tets });
  const rest = volumes(await rig.read(), tets).map(Math.abs);
  let s = await rig.read();
  for (let k = 0; k < 12; k++) {
    rig.step(10);
    s = await rig.read();
    volumes(s, tets).forEach((v, i) => expect(Math.abs(Math.abs(v) / rest[i]! - 1)).toBeLessThan(0.05));
  }
  const top = mean(9, (n) => s.pos(index(n % 3, 2, Math.floor(n / 3))))[1];
  // Between a stiff column (rho g h^2 / 2 / (2 mu + lambda)) and one free to bulge (/ (2 mu)).
  const load = (1000 * 9.81 * 0.25) / 2;
  expect(0.5 - top).toBeGreaterThan(load / 7.2e5);
  expect(0.5 - top).toBeLessThan(load / 1.2e5);
  for (let i = 0; i < bodies.length; i++) expect(Math.hypot(...s.lin(i))).toBeLessThan(5e-3);
  rig.destroy();
});

test('a falling, spinning soft cube is not braked by its own damping', async () => {
  const { bodies, tets } = block(2, 2, 2, 0.25, 500, { mu: 1e5, lambda: 4e5, damping: 0.02 });
  const w = 2;
  for (const b of bodies) b.linVel = [1 + w * (b.pos[2] - 0.25), 0, -w * (b.pos[0] - 0.25)];
  // Block descent only conserves momentum once it has converged, hence the iterations.
  const rig = await Rig.create({ bodies, tets, params: { iterations: 40 } });
  rig.step(30);
  const s = await rig.read();
  const v = mean(bodies.length, (i) => s.lin(i));
  expect(v[0]).toBeCloseTo(1, 1.7);
  expect(v[1]).toBeCloseTo(-9.81 / 2, 1);
  const c = mean(bodies.length, (i) => s.pos(i));
  let spin = 0, inertia = 0;
  for (let i = 0; i < bodies.length; i++) {
    const r = s.pos(i).map((x, k) => x - c[k]!), u = s.lin(i).map((x, k) => x - v[k]!);
    spin += r[2]! * u[0]! - r[0]! * u[2]!;
    inertia += r[0]! ** 2 + r[2]! ** 2;
  }
  expect(spin / inertia).toBeGreaterThan(0.93 * w);
  expect(spin / inertia).toBeLessThan(1.01 * w);
  rig.destroy();
});

test('a tetrahedron squashed inside out returns to its rest shape', async () => {
  const pos: Vec3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const rig = await Rig.create({
    bodies: pos.map((p) => particle(p)), tets: [{ bodies: [0, 1, 2, 3], mu: 2e4, lambda: 5e4, damping: 0.02 }], params: { gravity: [0, 0, 0] },
  });
  // Push the last vertex through the opposite face.
  rig.device.queue.writeBuffer(rig.buffers.poses, 3 * 32, new Float32Array([0.3, 0.3, -0.4]));
  rig.step(240);
  const s = await rig.read();
  const [v] = volumes(s, [{ bodies: [0, 1, 2, 3], mu: 0, lambda: 0, damping: 0 }]);
  expect(v! * 6).toBeCloseTo(1, 1.5);
  const edge = (i: number, j: number): number => Math.hypot(...s.pos(i).map((x, k) => x - s.pos(j)[k]!));
  for (const i of [1, 2, 3]) expect(edge(0, i)).toBeCloseTo(1, 1.7);
  rig.destroy();
});

/** A sheet held along one edge, without colliders. */
function sheet(over: Partial<ClothOptions> = {}): { scene: SceneDesc; cloth: Cloth } {
  const b = new SceneBuilder();
  const cloth = b.cloth({
    origin: [3, 1, 3], u: [0.1, 0, 0], v: [0, 0, 0.1], nx: 7, ny: 5, mass: 0.35, radius: 0.02, stretch: 400, shear: 150, damping: 0.1, ...clothBending(4e-3, 0.1),
    bendDamping: 0.02, material: b.material({ color: [1, 1, 1] }), pin: (i) => i < 2, ...over,
  });
  return { scene: { ...b.build(), colliders: [] }, cloth };
}

test('bend elements hold up a sheet as they do in the reference', async () => {
  const { scene, cloth } = sheet(), params = { iterations: 12 };
  const rig = await Rig.create({ ...scene, params });
  const world = new CpuWorld(scene, { ...params, angularDamping: 0 }, { order: 'color', precision: 'f32' });
  rig.step(50);
  for (let t = 0; t < 50; t++) world.step();
  const s = await rig.read(), tip = cloth.at(6, 2);
  scene.bodies.forEach((_, i) => s.pos(i).forEach((x, k) => expect(Math.abs(x - world.bodies.position(i)[k]!)).toBeLessThan(2e-3)));
  // It bends, but would hang without them.
  expect(1 - s.pos(tip)[1]).toBeGreaterThan(0.02);
  expect(1 - s.pos(tip)[1]).toBeLessThan(0.3);
  rig.destroy();
});

test('a bend element ends with its springs, and with its bodies', async () => {
  // Two lone corners that only a bend element holds back from falling: with everything whole, with a torn guard, and with a dead vertex.
  const drop = async (spoil: (rig: Rig) => void): Promise<number> => {
    const bodies = [fixed([0, 0, 0]), fixed([1, 0, 0]), particle([2, 0, 0]), particle([0, 5, 0]), particle([1, 5, 0])];
    const bends: BendDesc[] = [{ bodies: [0, 1, 2, 0], weights: [-1, 2, -1, 0], stiffness: 4000, damping: 0.05, springs: [0, 0xffffffff] }];
    const rig = await Rig.create({ bodies, bends, springs: [spring(3, 4)] });
    spoil(rig);
    rig.step(20);
    const y = (await rig.read()).pos(2)[1];
    rig.destroy();
    return -y;
  };
  const free = (9.81 / 2) * (20 / 60) ** 2;
  expect(await drop(() => {})).toBeLessThan(0.01);
  expect(await drop((rig) => rig.device.queue.writeBuffer(rig.buffers.springs, SPRING.flags * 4, new Uint32Array([SF.BROKEN])))).toBeGreaterThan(0.95 * free);
  expect(await drop((rig) => rig.device.queue.writeBuffer(rig.buffers.bodies, (BODY_WORDS + BODY.flags) * 4, new Uint32Array([BF.DEAD])))).toBeGreaterThan(0.95 * free);
});

/** A sheet of threads that hangs by its upper edge, with weights at the lower one that every thread along v feels alike and none can hold. */
function overloaded(): { scene: SceneDesc; torn: (isBroken: (spring: number) => boolean) => { lines: number[]; hanging: number } } {
  const b = new SceneBuilder(), nx = 6, ny = 9, d = 0.1;
  const cloth = b.cloth({ origin: [0, 0, 0], u: [d, 0, 0], v: [0, d, 0], nx, ny, fabric: 'linen', tear: 6, hem: 3, material: b.material({ color: [1, 1, 1] }), pin: (_, j) => j === ny - 1 });
  const scene = { ...b.build(), colliders: [] };
  for (let i = 0; i < nx; i++) scene.bodies[cloth.at(i, 0)]!.mass = i === 0 || i === nx - 1 ? 3 : 1;
  const column = (body: number): number => Math.round(scene.bodies[body]!.pos[0] / d);
  return {
    scene,
    torn: (isBroken) => {
      const lines = Array.from({ length: nx }, () => 0), whole = new Set([cloth.at(0, ny - 1)]);
      scene.springs.forEach((s, i) => { if (isBroken(i) && column(s.bodyA) === column(s.bodyB)) lines[column(s.bodyA)]!++; });
      for (let grew = true; grew;) {
        const before = whole.size;
        scene.springs.forEach((s, i) => { if (!isBroken(i) && (whole.has(s.bodyA) || whole.has(s.bodyB))) whole.add(s.bodyA).add(s.bodyB); });
        grew = whole.size > before;
      }
      return { lines, hanging: Array.from({ length: nx }, (_, i) => cloth.at(i, 0)).filter((v) => whole.has(v)).length };
    },
  };
}

test('a sheet with too much to hold rips once along a line, and nothing goes on hanging by the diagonals', async () => {
  const { scene, torn } = overloaded();
  const rig = await Rig.create(scene), world = new CpuWorld(scene, { angularDamping: 0 }, { order: 'color', precision: 'f32' });
  rig.step(12);
  for (let t = 0; t < 12; t++) world.step();
  const s = await rig.read(), gpu = torn((i) => (s.springFlags(i) & SF.BROKEN) !== 0);
  expect(gpu).toEqual({ lines: [1, 1, 1, 1, 1, 1], hanging: 0 });
  expect(torn((i) => world.isSpringBroken(i))).toEqual(gpu);
  rig.destroy();
});

test('threads that keep their length hold a sheet as they do in the reference', async () => {
  const { scene } = sheet({ threads: 'rod' }), world = new CpuWorld(scene, { angularDamping: 0 }, { order: 'color', precision: 'f32' });
  const rig = await Rig.create(scene);
  rig.step(25);
  for (let t = 0; t < 25; t++) world.step();
  const s = await rig.read();
  scene.bodies.forEach((_, i) => s.pos(i).forEach((x, k) => expect(Math.abs(x - world.bodies.position(i)[k]!)).toBeLessThan(2e-3)));
  rig.destroy();
});
