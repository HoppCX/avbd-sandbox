import { afterEach, expect, test } from 'vitest';
import type { BodyDesc, TetDesc, Vec3 } from '../../src/scene/types.ts';
import { deviceErrors } from './helpers.ts';
import { particle, Rig, type Snapshot } from './solverRig.ts';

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
