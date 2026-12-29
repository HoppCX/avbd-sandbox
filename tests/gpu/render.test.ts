import { afterEach, describe, expect, test } from 'vitest';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { BF, NONE, SF, SPRING } from '../../src/gpu/layout.ts';
import type { GpuContext } from '../../src/gpu/device.ts';
import { compiled } from '../../src/gpu/compile.ts';
import { packPalette } from '../../src/render/color.ts';
import { VIEWS, createFrameStruct, writeFrame } from '../../src/render/frame.ts';
import { BUCKETS, FIRST_BUCKET } from '../../src/render/geometry.ts';
import { REVEAL_SECONDS } from '../../src/render/reveal.ts';
import { InstanceStage } from '../../src/render/instances.ts';
import { cameraFrame, cross, dot, fitCascades, length, sub, transformPoint } from '../../src/render/math.ts';
import { Renderer } from '../../src/render/renderer.ts';
import { THEMES } from '../../src/render/theme.ts';
import { DEFAULT_VIEW, type FrameInput, type ViewSettings } from '../../src/render/types.ts';
import { HULL_CLASSES } from '../../src/gpu/render-data.ts';
import { hullOf, hullRadius } from '../../src/math/hull.ts';
import type { MaterialDesc, Quat, Vec3, VisualShape } from '../../src/scene/types.ts';
import type { RenderWorld } from '../../src/sim/types.ts';
import { SyntheticWorld, axisAngle, random } from '../../tools/render-demo/synthetic.ts';
import { deviceErrors, testCanvas, testDevice } from './helpers.ts';

const CAMERA = { eye: [0, 4, 8] as Vec3, target: [0, 0.5, 0] as Vec3, up: [0, 1, 0] as Vec3, fov: 0.7 };
const input = (view: Partial<ViewSettings> = {}, rest: Partial<FrameInput> = {}): FrameInput =>
  ({ camera: CAMERA, alpha: 1, time: 0, view: { ...DEFAULT_VIEW, ...view }, reveal: Infinity, highlight: -1, lines: [], spheres: [], ...rest });

afterEach(() => { expect(deviceErrors).toEqual([]); });

/** Runs only the culling stage and returns its output. */
async function cull(source: SyntheticWorld, frameInput: FrameInput) {
  const device = await testDevice();
  const frame = createFrameStruct();
  const uniform = (data: Float32Array<ArrayBuffer>): GPUBuffer => {
    const b = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };
  const world: RenderWorld = source.build(device);
  const camera = cameraFrame(frameInput.camera, 1.6);
  const cascades = fitCascades(camera, THEMES.day.lighting.sun, 2048);
  writeFrame(frame, frameInput, {
    camera, cascades, size: [1600, 1000], canvas: [1600, 1000], samples: 4, shadowRes: 2048,
    visualCount: world.visualCount, springCount: world.springCount, chipCount: 0, groundY: world.groundY, bvhLeaves: 1, extent: { origin: [0, 0, 0], length: 1, radius: 1 },
  });
  const stage = InstanceStage.create(device, uniform(frame.f), uniform(packPalette()));
  await compiled(device);
  stage.setWorld(world);
  const enc = device.createCommandEncoder();
  stage.encodeCulling(enc, world.visualCount, world.springCount, null);
  device.queue.submit([enc.finish()]);
  const { insts, list, draws } = stage.debug!;
  const out = { insts: await readBuffer(device, insts), list: new Uint32Array(await readBuffer(device, list)), draws: new Uint32Array(await readBuffer(device, draws)) };
  stage.destroy();
  return { ...out, camera, cascades, f: new Float32Array(out.insts), u: new Uint32Array(out.insts) };
}

/** Instance indices each view draws, with the bucket they were put in. */
function drawn(r: { draws: Uint32Array; list: Uint32Array }, view: number): Map<number, number> {
  const found = new Map<number, number>();
  for (let b = 0; b < BUCKETS; b++) {
    const at = (view * BUCKETS + b) * 8;
    expect(r.draws[at + 4]).toBe(0); // firstInstance must stay 0 without 'indirect-first-instance'
    for (let k = 0; k < r.draws[at + 1]!; k++) {
      const i = r.list[r.draws[at + 5]! + k]!;
      expect(found.has(i)).toBe(false);
      found.set(i, b);
    }
  }
  return found;
}

describe('resolve and cull', () => {
  test('100k instances: every view draws exactly what a brute-force test says, each once, in its own bucket', async () => {
    const w = new SyntheticWorld(), rnd = random(3);
    const m = w.material('#888888');
    const n = 100_000, dead = new Set<number>();
    const shapes: VisualShape[] = [
      { type: 'box', half: [0.3, 0.2, 0.4] }, { type: 'sphere', radius: 0.3 }, { type: 'capsule', radius: 0.1, halfLength: 0.4 },
      { type: 'cylinder', radius: 0.3, halfLength: 0.2 }, { type: 'torus', radius: 0.4, tube: 0.1 },
    ];
    const bounds = [Math.hypot(0.3, 0.2, 0.4), 0.3, 0.5, Math.hypot(0.3, 0.2), 0.5];
    const first = [FIRST_BUCKET.box, FIRST_BUCKET.sphere, FIRST_BUCKET.capsule, FIRST_BUCKET.cylinder, FIRST_BUCKET.torus, FIRST_BUCKET.coil];
    for (let i = 0; i < n; i++) {
      const gone = rnd() < 0.02;
      if (gone) dead.add(i);
      w.add(shapes[i % 5]!, m, [(rnd() - 0.5) * 120, rnd() * 20, (rnd() - 0.5) * 120], axisAngle([1, 2, 3], rnd() * 6), gone ? BF.DYNAMIC | BF.DEAD : BF.DYNAMIC);
    }
    const r = await cull(w, input({}, { highlight: 77 }));
    const { planes } = r.camera;
    const scale = 1000 / (2 * r.camera.tanY);
    let ambiguous = 0;
    for (let view = 0; view < 4; view++) {
      const got = drawn(r, view);
      let expected = 0;
      for (let i = 0; i < n; i++) {
        const p = w.positions[i]!, bound = bounds[i % 5]!;
        // Signed margin: positive when drawn. Borderline cases may round either way on the GPU.
        let margin: number;
        if (view === 0) {
          margin = Infinity;
          for (let k = 0; k < 5; k++) margin = Math.min(margin, planes[k * 4]! * p[0] + planes[k * 4 + 1]! * p[1] + planes[k * 4 + 2]! * p[2] + planes[k * 4 + 3]! + bound);
          const depth = Math.max(r.camera.near, dot([p[0] - CAMERA.eye[0], p[1] - CAMERA.eye[1], p[2] - CAMERA.eye[2]], r.camera.forward));
          margin = Math.min(margin, (bound * scale) / depth - 0.3);
        } else {
          const c = r.cascades[view - 1]!, q = transformPoint(c.matrix, p);
          margin = Math.min((1 - Math.max(Math.abs(q[0]), Math.abs(q[1]))) * c.extent + bound, (0.5 - Math.abs(q[2] - 0.5)) * c.depth + bound, bound - 0.5 * c.texel);
        }
        if (Math.abs(margin) < 1e-3) { ambiguous++; continue; }
        const visible = margin > 0 && !dead.has(i);
        if (got.has(i) !== visible) throw new Error(`view ${view}, instance ${i}: drawn ${got.has(i)}, expected ${visible} (margin ${margin})`);
        if (visible) {
          expected++;
          const bucket = got.get(i)!;
          if (bucket < first[i % 5]! || bucket >= first[(i % 5) + 1]!) throw new Error(`instance ${i} of shape ${i % 5} in bucket ${bucket}`);
        }
      }
      expect(expected).toBeGreaterThan(100);
    }
    expect(ambiguous).toBeLessThan(100);
    const outline = drawn(r, VIEWS - 1);
    expect([...outline.keys()]).toEqual(drawn(r, 0).has(77) ? [77] : []);
  });

  test('spheres get finer with projected size', async () => {
    const w = new SyntheticWorld(), m = w.material('#888888');
    // About 800, 200, 50, 12 and 2 pixels of radius.
    for (const d of [-0.5, 3.9, 21.7, 96, 588]) w.add({ type: 'sphere', radius: 1 }, m, [0, 0, -d]);
    const r = await cull(w, input({}, { camera: { eye: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 0.8 } }));
    const got = drawn(r, 0), buckets = [0, 1, 2, 3, 4].map((i) => got.get(i)!);
    for (let i = 1; i < 5; i++) expect(buckets[i]!).toBeLessThan(buckets[i - 1]!);
  });

  test('hulls are drawn with as many triangles as their class needs, and arrive without losing their records', async () => {
    const w = new SyntheticWorld(), m = w.material('#888888');
    const prism = (sides: number): Vec3[] => Array.from({ length: 2 * sides }, (_, i) => [Math.cos((i / sides) * 2 * Math.PI), i < sides ? -0.5 : 0.5, Math.sin((i / sides) * 2 * Math.PI)]);
    const sides = [3, 4, 5, 8, 16, 4];
    sides.forEach((n, i) => w.hull(prism(n), m, [i * 2.5 - 6, 1, -4]));
    w.box([1, 1, 1], m, [0, 1, -8]);
    const r = await cull(w, input()), got = drawn(r, 0);
    // 4 n - 4 triangles.
    expect(sides.map((_, i) => HULL_CLASSES[got.get(i)! - FIRST_BUCKET.hull])).toEqual([12, 12, 28, 28, 60, 12]);
    expect(got.get(6)).toBe(FIRST_BUCKET.box);
    expect(r.draws.slice((got.get(4)! * 8), got.get(4)! * 8 + 5)).toEqual(new Uint32Array([180, 1, 0, 0, 0]));
    const world = w.build(await testDevice()), records = new Float32Array(await readBuffer(await testDevice(), world.hulls!));
    const middle = await cull(w, input({}, { reveal: 0.7 * REVEAL_SECONDS }));
    sides.forEach((n, i) => {
      const at = Math.floor(r.f[i * 16 + 8]! / 4);
      expect(records.slice(4 * at, 4 * at + 4)).toEqual(new Float32Array([2 * n, n + 2, 3 * n, 4 * n - 4]));
      expect(middle.f[i * 16 + 8]).toBe(r.f[i * 16 + 8]);
      const size = middle.f[i * 16 + 10]!, points = (w.visuals[i]!.shape as { points: Vec3[] }).points;
      expect(middle.f[i * 16 + 3]).toBeCloseTo(size * hullRadius(points), 5);
      // Every side of a triangle knows the face beyond it, or that there is none.
      const { faces } = hullOf(points), triangles = at + 1 + 2 * n + 2 * (n + 2) + 3 * n;
      for (let t = 0; t < 4 * n - 4; t++) {
        const [a, b, c, w_] = records.slice(4 * (triangles + t)), own = faces[Math.floor(w_!)]!.loop;
        [[a, b], [b, c], [c, a]].forEach(([p, q], k) => {
          const beyond = Math.floor(w_! * 64 ** (k + 1)) % 64, k0 = own.indexOf(p!);
          if (own[(k0 + 1) % own.length] !== q) { expect(beyond).toBe(63); return; }
          const other = faces[beyond]!.loop;
          expect(other[(other.indexOf(q!) + 1) % other.length]).toBe(p);
        });
      }
    });
    expect(sides.some((_, i) => { const size = middle.f[i * 16 + 10]!; return size > 0 && size < 1; })).toBe(true);
    world.destroy();
  });

  test('poses are interpolated along the short arc and visual offsets applied', async () => {
    const w = new SyntheticWorld(), m = w.material('#888888');
    const turn = axisAngle([0, 0, 1], 1);
    const b = w.box([1, 1, 1], m, [4, 0, 0], turn.map((x) => -x) as Quat); // same rotation, opposite sign
    w.previous.set(b, { pos: [0, 0, 0], rot: [0, 0, 0, 1] });
    w.visuals[0]!.pos = [1, 0, 0];
    const { f } = await cull(w, input({}, { alpha: 0.5 }));
    expect(Array.from(f.slice(0, 3)).map((x) => +x.toFixed(4))).toEqual([2 + Math.cos(0.5), Math.sin(0.5), 0].map((x) => +x.toFixed(4)));
    const q = Array.from(f.slice(4, 8)), sign = Math.sign(q[3]!);
    axisAngle([0, 0, 1], 0.5).forEach((x, i) => expect(q[i]! * sign).toBeCloseTo(x, 5));
  });

  test('springs become capsules between their anchors, soft ones coils; broken and hidden ones vanish', async () => {
    const w = new SyntheticWorld(), m = w.material('#888888');
    const a = w.body([0, 1, 0]), b = w.body([3, 1, 4], axisAngle([0, 1, 0], Math.PI / 2));
    w.spring(a, b, 0.05, m, 'rope'); w.spring(a, b, 0.02, m, 'spring', 2); w.spring(a, b, 0.05, m); w.spring(a, b, 0, m);
    w.springs[0]!.rB = [1, 0, 0]; // turns to world (0, 0, -1)
    w.springs[2]!.broken = true;
    const { f, u } = await cull(w, input());
    const len = Math.hypot(3, 3);
    expect([f[0], f[1], f[2]]).toEqual([1.5, 1, 1.5]);
    expect(f[9]).toBeCloseTo(len / 2, 5);
    const q = f.slice(4, 8); // local +Y must map to the direction from a to b
    const up = [2 * (q[0]! * q[1]! - q[2]! * q[3]!), 1 - 2 * (q[0]! ** 2 + q[2]! ** 2), 2 * (q[1]! * q[2]! + q[0]! * q[3]!)];
    [3 / len, 0, 3 / len].forEach((x, i) => expect(up[i]).toBeCloseTo(x, 5));
    expect([0, 1].map((i) => u[i * 16 + 14]! & 255)).toEqual([2, 6]);
    expect([f[2 * 16 + 3], f[3 * 16 + 3]]).toEqual([-1, -1]);
    expect(SPRING.radius).toBe(14); expect(SF.BROKEN).toBe(256);
  });

  test('a scene arrives from nothing and ends exactly on its poses', async () => {
    const w = new SyntheticWorld(), m = w.material('#888888');
    const low = w.box([0.2, 0.1, 0.1], m, [0, 0.1, 0]), high = w.box([0.2, 0.1, 0.1], m, [0, 0.9, 0], axisAngle([0, 1, 0], 1));
    w.add({ type: 'torus', radius: 0.3, tube: 0.05 }, m, [0.5, 0.5, 0], undefined, 0);
    w.spring(low, high, 0.05, m);
    const at = async (reveal: number): Promise<Float32Array> => (await cull(w, input({}, { reveal }))).f.slice(0, 4 * 16);
    const there = await at(Infinity);
    expect(Array.from(await at(REVEAL_SECONDS))).toEqual(Array.from(there));
    const start = await at(0), middle = await at(0.45 * REVEAL_SECONDS);
    for (let i = 0; i < 4; i++) expect(start[i * 16 + 3]).toBe(-1);
    // Bounding radii: the lower box is further on its way than the upper one, and both come from above.
    expect(middle[3]! / there[3]!).toBeGreaterThan(middle[16 + 3]! / there[16 + 3]!);
    expect(middle[1]!).toBeGreaterThan(there[1]!);
  });

  test('the level ground plane is left to the ground shader, a tilted one is drawn', async () => {
    const w = new SyntheticWorld(), m = w.material('#888888');
    w.add({ type: 'plane' }, m, [0, 0, 0], [0, 0, 0, 1], 0);
    w.add({ type: 'plane' }, m, [0, 0, 0], axisAngle([0, 0, 1], 0.3), 0);
    const { f, u } = await cull(w, input());
    expect(f[3]).toBe(-1);
    expect(f[16 + 3]).toBeGreaterThan(50);
    expect(u[16 + 14]! & 255).toBe(0);
  });
});

let shared: Promise<{ device: GPUDevice; renderer: Renderer; read: ReturnType<typeof testCanvas>['read'] }> | undefined;
const W = 240, H = 150;
function rig() {
  shared ??= (async () => {
    const device = await testDevice();
    const adapter = (await navigator.gpu.requestAdapter())!;
    const gpu: GpuContext = { adapter, device, timestamps: device.features.has('timestamp-query'), adapterName: 'test' };
    const { canvas, read } = testCanvas(device, W, H);
    return { device, read, renderer: await Renderer.create(gpu, canvas) };
  })();
  return shared;
}

const rgb = (hex: string): number[] => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const luma = (c: readonly number[]): number => (c[0]! + c[1]! + c[2]!) / 3;
/** Canvas pixel of a world point for CAMERA. */
const pixelOf = (p: Vec3): [number, number] => {
  const c = transformPoint(cameraFrame(CAMERA, W / H).viewProj, p);
  return [Math.floor((c[0] / c[3] * 0.5 + 0.5) * W), Math.floor((0.5 - c[1] / c[3] * 0.5) * H)];
};

/** Pieces of the torn triangles of the first surface: three corners each. */
async function piecesOf(renderer: Renderer, device: GPUDevice): Promise<{ p: Vec3; triangle: number; corner: number; loose: boolean }[][]> {
  const { pieces, args } = renderer.debug.surfaces.debug!.pieces[0]!;
  const count = new Uint32Array(await readBuffer(device, args))[0]!, data = await readBuffer(device, pieces, 0, Math.max(16, count * 16));
  const f = new Float32Array(data), u = new Uint32Array(data);
  const vertex = (i: number) => ({ p: [f[4 * i]!, f[4 * i + 1]!, f[4 * i + 2]!] as Vec3, triangle: u[4 * i + 3]! & 0x7ffffff, loose: (u[4 * i + 3]! & 0x8000000) !== 0, corner: ((u[4 * i + 3]! >>> 28) & 3) === 3 ? u[4 * i + 3]! >>> 30 : (u[4 * i + 3]! >>> 28) & 3 });
  return Array.from({ length: count / 3 }, (_, i) => [vertex(3 * i), vertex(3 * i + 1), vertex(3 * i + 2)]);
}
const areaOf = (a: Vec3, b: Vec3, c: Vec3): number => length(cross(sub(b, a), sub(c, a))) / 2;

describe('torn cloth', () => {
  const N = 12, CELL = 0.1, SIDE = N * CELL;
  /** Cloth of N x N cells with a spring on every edge, and the edges that the predicate names broken. Threads and diagonals are as in a real one. */
  function cloth(place: (u: number, v: number) => Vec3, broken: (a: [number, number], b: [number, number]) => boolean) {
    const w = new SyntheticWorld(), m = w.material('#cc8888');
    w.sheet(N, N, m, place);
    w.weave(N, [SIDE, SIDE], broken);
    return w;
  }
  const flat = (u: number, v: number): Vec3 => [(u - 0.5) * SIDE, 0.5 + v * SIDE, 0];
  /** What is drawn of it: whole triangles and pieces. */
  async function drawnArea(w: SyntheticWorld): Promise<{ whole: number; all: Awaited<ReturnType<typeof piecesOf>>; pieces: Awaited<ReturnType<typeof piecesOf>>; area: number }> {
    const { device, renderer } = await rig();
    renderer.setWorld(w.build(device));
    renderer.render(input());
    await compiled(device);
    renderer.render(input());
    const live = new Uint32Array(await readBuffer(device, renderer.debug.surfaces.debug!.alive[0]!));
    let whole = 0;
    for (let i = 0; i < live.length; i += 3) if (live[i] !== NONE) whole += areaOf(w.positions[live[i]!]!, w.positions[live[i + 1]!]!, w.positions[live[i + 2]!]!);
    const all = await piecesOf(renderer, device), pieces = all.filter(([a]) => !a!.loose);
    return { whole, all, pieces, area: whole + pieces.reduce((sum, [a, b, c]) => sum + areaOf(a!.p, b!.p, c!.p), 0) };
  }
  const near = (w: SyntheticWorld, pieces: Awaited<ReturnType<typeof piecesOf>>): void => {
    for (const { p, triangle, corner } of pieces.flat()) expect(length(sub(p, w.positions[w.sheets[0]!.triangles[3 * triangle + corner]!]!))).toBeLessThan(CELL);
  };

  test('a cut takes nothing away, on flat cloth nor in its folds', async () => {
    const folded = (u: number, v: number): Vec3 => [(u - 0.5) * SIDE, 0.5 + v * SIDE, 0.05 * Math.sin(u * 9)];
    // Down between two threads, slantwise, and down to a point in the middle.
    const cuts: ((a: [number, number], b: [number, number]) => boolean)[] = [
      (a, b) => Math.min(a[0], b[0]) === 5 && Math.max(a[0], b[0]) === 6,
      (a, b) => (a[0] + 2 * a[1] - 17.5) * (b[0] + 2 * b[1] - 17.5) < 0,
      (a, b) => Math.min(a[0], b[0]) === 5 && Math.max(a[0], b[0]) === 6 && Math.min(a[1], b[1]) > 5,
    ];
    for (const place of [flat, folded]) {
      const { area: all, pieces: none } = await drawnArea(cloth(place, () => false));
      expect(none.length).toBe(0);
      for (const cut of cuts) {
        const w = cloth(place, cut), { area, pieces } = await drawnArea(w);
        expect(pieces.length).toBeGreaterThan(10);
        expect(Math.abs(area / all - 1)).toBeLessThan(0.03);
        near(w, pieces);
      }
    }
  });

  test('the halves of a cut keep their size and a straight edge half way between the threads when they part', async () => {
    const w = cloth((u, v) => { const [x, y, z] = flat(u, v); return u > 0.46 ? [x + 1, y, z + 0.5] : [x, y, z]; }, (a, b) => Math.min(a[0], b[0]) === 5 && Math.max(a[0], b[0]) === 6);
    const { area, all, pieces } = await drawnArea(w);
    expect(Math.abs(area / SIDE ** 2 - 1)).toBeLessThan(1e-3);
    near(w, all);
    expect(all.length).toBeGreaterThan(pieces.length); // loose threads
    const middle = (5.5 / N - 0.5) * SIDE;
    // Nothing reaches across: what is not on a thread lies on one of the two edges.
    for (const { p: [x, , z] } of pieces.flat()) {
      const right = z > 0.25, own = right ? x - 1 : x;
      expect(Math.min(Math.abs(own - middle), Math.abs(own - middle - (right ? CELL / 2 : -CELL / 2)))).toBeLessThan(1e-4);
    }
  });

  test('scraps and single threads keep their directions, and a removed vertex leaves nothing', async () => {
    const { device, renderer } = await rig();
    // First the rest of the cloth goes, then the lone vertex turns up elsewhere.
    const w = cloth(flat, (a, b) => [a, b].some(([i, j]) => i === 6 && j === 6));
    const { area } = await drawnArea(w);
    expect(Math.abs(area / SIDE ** 2 - 1)).toBeLessThan(0.01);
    const lone = w.sheets[0]!.triangles.find((v) => { const i = v - w.sheets[0]!.triangles[0]!; return i % (N + 1) === 6 && Math.floor(i / (N + 1)) === 6; })!;
    w.positions[lone] = [0.4, 2.5, 1];
    const world = w.build(device);
    renderer.setWorld(world);
    renderer.render(input());
    const scrap = (await piecesOf(renderer, device)).filter(([a]) => !a!.loose && w.sheets[0]!.triangles[3 * a!.triangle + a!.corner] === lone);
    expect(scrap.reduce((sum, [a, b, c]) => sum + areaOf(a!.p, b!.p, c!.p), 0)).toBeCloseTo(CELL ** 2, 5);
    const triangles = w.sheets[0]!.triangles.slice();
    for (let t = 0; t < triangles.length; t += 3) if (triangles.slice(t, t + 3).includes(lone)) triangles.fill(triangles[t]!, t, t + 3);
    device.queue.writeBuffer(world.surfaces[0]!.triangles, 0, new Uint32Array(triangles));
    renderer.render(input());
    expect((await piecesOf(renderer, device)).length).toBe(0);
  });

  test.each(['raster', 'traced'] as const)('pieces are drawn, shaded and cast shadows like the cloth they come from (%s)', async (lighting) => {
    const { device, renderer, read } = await rig();
    const cut = (a: [number, number], b: [number, number]): boolean => Math.min(a[0], b[0]) === 5 && Math.max(a[0], b[0]) === 6;
    if (lighting === 'traced') await renderer.prepareTracing();
    const pictures = [];
    for (const broken of [(): boolean => false, cut]) {
      const w = cloth((u, v) => flat(u, v).map((x, k) => (k === 1 ? x : x * 2)) as Vec3, broken);
      w.sheets[0]!.size = [2 * SIDE, SIDE];
      const world = w.build(device);
      if (lighting === 'traced') await world.buildTree();
      renderer.setWorld(world);
      renderer.render(input({ lighting, bloom: false }));
      await compiled(device);
      for (let i = 0; i < 6; i++) renderer.render(input({ lighting, bloom: false }));
      expect(renderer.debug.traced !== null).toBe(lighting === 'traced');
      pictures.push(await read());
    }
    const [whole, parted] = pictures as [Awaited<ReturnType<typeof read>>, Awaited<ReturnType<typeof read>>];
    const [x0] = pixelOf([-0.35, 1, 0]), [x1] = pixelOf([0.15, 1, 0]), [, y] = pixelOf([0, 1, 0]);
    for (let x = x0; x <= x1; x++) expect(Math.abs(luma(whole(x, y)) - luma(parted(x, y)))).toBeLessThan(12);
  });
});

describe('pictures', () => {
  test.each(['day', 'night'] as const)('%s: the void is the page colour, with or without a world', async (theme) => {
    const { device, renderer, read } = await rig();
    const level = { ...CAMERA, eye: [0, 1, 8] as Vec3, target: [0, 1, 0] as Vec3 };
    renderer.setWorld(null);
    renderer.render(input({ theme }, { camera: { ...level, target: [0, -3, 0] } }));
    const empty = await read();
    for (const [x, y] of [[3, 3], [120, 75], [230, 140]] as const) empty(x, y).forEach((v, i) => expect(Math.abs(v - rgb(THEMES[theme].background)[i]!)).toBeLessThanOrEqual(1));
    renderer.setWorld(new SyntheticWorld().build(device));
    renderer.render(input({ theme }, { camera: level }));
    const horizon = await read();
    // No visible line where the ground ends: neighbouring rows across the horizon differ by at most the dither.
    for (let y = 70; y < 80; y++) horizon(20, y).forEach((v, i) => expect(Math.abs(v - horizon(20, y + 1)[i]!)).toBeLessThanOrEqual(3));
    horizon(20, 77).forEach((v, i) => expect(Math.abs(v - rgb(THEMES[theme].background)[i]!)).toBeLessThanOrEqual(2));
  });

  test.each([true, false])('shadows fall away from the sun, start at the contact and leave lit faces clean (msaa %s)', async (antialias) => {
    const { device, renderer, read } = await rig();
    const w = new SyntheticWorld();
    w.box([0.5, 0.5, 0.5], w.material('#ffffff'), [0, 0.5, 0]);
    renderer.setWorld(w.build(device));
    renderer.render(input({ antialias, bloom: false }));
    const px = await read();
    renderer.render(input({ antialias, bloom: false, shadows: false }));
    const without = await read();
    const [sx, , sz] = THEMES.day.lighting.sun;
    const flat = Math.hypot(sx, sz);
    const beside = (d: number): Vec3 => [(-sx / flat) * d, 0, (-sz / flat) * d];
    const ratio = (p: Vec3): number => { const [x, y] = pixelOf(p); return luma(px(x, y)) / luma(without(x, y)); };
    expect(ratio([0.62, 0, 0.1])).toBeLessThan(0.85);        // ground right next to the shaded side
    expect(ratio(beside(-1.5))).toBeGreaterThan(0.99);       // towards the sun
    expect(ratio(beside(4))).toBeGreaterThan(0.99);          // past the end of the shadow
    // No acne on the top or on the ground: shadow mapping changes nothing where nothing is in the way.
    for (let i = 0; i < 40; i++) {
      expect(ratio([-0.4 + 0.02 * i, 1, -0.35 + 0.0175 * i])).toBeGreaterThan(0.985);
      expect(ratio([-2.5 + 0.03 * i, 0, 1.5])).toBeGreaterThan(0.985);
    }
  });

  test('moving, highlighted, dead and newly added bodies all show up in the picture', async () => {
    const { device, renderer, read } = await rig();
    const w = new SyntheticWorld(), red = w.material('#d02010');
    const b = w.box([0.3, 0.3, 0.3], red, [1.5, 0.3, 0]);
    w.previous.set(b, { pos: [-1.5, 0.3, 0], rot: [0, 0, 0, 1] });
    w.box([0.3, 0.3, 0.3], red, [0, 0.3, 2], [0, 0, 0, 1], BF.DEAD | BF.DYNAMIC);
    const world = w.build(device);
    renderer.setWorld(world);
    const isRed = async (p: Vec3): Promise<boolean> => { const [x, y] = pixelOf(p); const c = (await read())(x, y); return c[0] > 1.7 * c[2]; };
    renderer.render(input({}, { alpha: 0 }));
    expect([await isRed([-1.5, 0.6, 0]), await isRed([1.5, 0.6, 0]), await isRed([0, 0.6, 2])]).toEqual([true, false, false]);
    renderer.render(input({}, { alpha: 0.5 }));
    expect([await isRed([0, 0.6, 0]), await isRed([-1.5, 0.6, 0])]).toEqual([true, false]);
    renderer.render(input({ bloom: false }));
    const plain = await read();
    renderer.render(input({ bloom: false }, { highlight: b }));
    const marked = await read();
    const [x, y] = pixelOf([1.5, 0.6, 0]);
    let changed = 0;
    for (let dx = -40; dx <= 40; dx++) if (luma(plain(x + dx, y)) !== luma(marked(x + dx, y))) changed++;
    expect(changed).toBeGreaterThan(10);
    expect(marked(20, 140)).toEqual(plain(20, 140));
    world.visualCount = 0; // counts may change without a new generation
    renderer.render(input());
    expect(await isRed([1.5, 0.6, 0])).toBe(false);
  });

  test('smooth normals follow the surface and torn triangles disappear', async () => {
    const { device, renderer } = await rig();
    const w = new SyntheticWorld(), m = w.material('#cc8888');
    const sphere = (u: number, v: number): Vec3 => {
      const a = (u - 0.5) * 1.6, e = (v - 0.5) * 1.6;
      return [2 * Math.sin(a) * Math.cos(e), 3 + 2 * Math.sin(e), 2 * Math.cos(a) * Math.cos(e)];
    };
    const a = w.body([0, 0, 0]);
    w.sheet(16, 16, m, sphere);
    w.spring(a, a, 0, m); w.spring(a, a, 0, m);
    w.springs[1]!.broken = true;
    const count = 16 * 16 * 2;
    w.sheets[0]!.tears = Array.from({ length: count * 3 }, (_, i) => (i === 7 * 3 + 2 ? 1 : i % 3 === 0 ? 0 : NONE));
    renderer.setWorld(w.build(device));
    renderer.render(input({ overlayBvh: true }));
    const { normals, alive } = renderer.debug.surfaces.debug!;
    const n = new Int32Array(await readBuffer(device, normals)), live = new Uint32Array(await readBuffer(device, alive[0]!));
    for (let i = 0; i < count; i++) expect([live[i * 3], live[i * 3 + 1], live[i * 3 + 2]]).toEqual(i === 7 ? [NONE, NONE, NONE] : w.sheets[0]!.triangles.slice(i * 3, i * 3 + 3));
    for (let j = 3; j < 14; j++) for (let i = 3; i < 14; i++) {
      const at = 1 + j * 17 + i, p = sphere(i / 16, j / 16);
      const v = [n[at * 4]!, n[at * 4 + 1]!, n[at * 4 + 2]!], l = Math.hypot(...v);
      expect((v[0]! * p[0] + v[1]! * (p[1] - 3) + v[2]! * p[2]) / (2 * l)).toBeGreaterThan(0.999);
    }
  });

  /** Mean brightness of the middle of a curtain of 2 x 2 m seen from the side of the sun or against it. */
  async function toneOf(material: Partial<MaterialDesc>, against: boolean, size: [number, number] | null, more?: (w: SyntheticWorld) => void): Promise<number> {
    const { device, renderer, read } = await rig();
    const w = new SyntheticWorld(), m = w.material({ color: [0.6, 0.3, 0.2], ...material });
    w.sheet(8, 8, m, (u, v) => [(u - 0.5) * 2, 2 * v, 0]);
    if (size) w.sheets[0]!.size = size;
    more?.(w);
    renderer.setWorld(w.build(device));
    renderer.render(input({ bloom: false, ambientOcclusion: false }, against ? { camera: { ...CAMERA, eye: [0, 4, -8] } } : {}));
    const px = await read(), [x, y] = pixelOf([0, 1, 0]);
    let sum = 0;
    for (let dy = -8; dy <= 8; dy++) for (let dx = -8; dx <= 8; dx++) sum += luma(px(x + dx, y + dy)) / 289;
    return sum;
  }

  test('sheer cloth glows with the light behind it, until something stands in between', async () => {
    const [wool, cotton, voile] = [await toneOf({ sheer: 0 }, true, null), await toneOf({}, true, null), await toneOf({ sheer: 0.9 }, true, null)];
    expect(cotton).toBeGreaterThan(wool + 4);
    expect(voile).toBeGreaterThan(cotton + 4);
    const shaded = await toneOf({ sheer: 0.9 }, true, null, (w) => { const { sun } = THEMES.day.lighting; w.box([0.9, 0.9, 0.9], w.material('#888888'), [sun[0] * 2.5, 1 + sun[1] * 2.5, sun[2] * 2.5]); });
    expect(shaded).toBeLessThan(cotton);
  });

  test('threads and hem leave the tone of cloth as it is, near and far', async () => {
    for (const roughness of [0.3, 0.9]) {
      const plain = await toneOf({ roughness }, false, null);
      expect(Math.abs((await toneOf({ roughness }, false, [2, 2])) / plain - 1)).toBeLessThan(0.08);
      expect(Math.abs((await toneOf({ roughness }, false, [0.2, 0.2])) / plain - 1)).toBeLessThan(0.08);
    }
  });

  test('every mode, overlay and option renders without validation errors', async () => {
    const { device, renderer, read } = await rig();
    const w = new SyntheticWorld(), m = w.material({ color: [0.5, 0.4, 0.3], pattern: 2 });
    const a = w.box([0.4, 0.4, 0.4], m, [0, 0.4, 0]), b = w.box([0.4, 0.4, 0.4], m, [0, 1.2, 0]);
    w.contacts.push({ a, b, n: [0, 1, 0], points: [{ rA: [0.4, 0.4, 0.4], force: 20 }, { rA: [-0.4, 0.4, 0.4], force: 0 }] });
    w.joints.push({ a, b, rA: [0, 0.4, 0], rB: [0, -0.4, 0], peak: 0.5, hinge: true });
    w.spring(a, b, 0.05, m); w.sheet(4, 4, m, (u, v) => [u + 1, v + 1, 0], false, false);
    const gem = w.hull([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map((p) => p.map((x) => 0.4 * x) as Vec3), m, [-1.5, 0.5, 1]);
    w.infos[gem] = [40, 400, 3, 1e-2];
    const world = w.build(device);
    renderer.setWorld(world);
    // Hulls are compiled when the first of them is seen, and nothing else waits for them.
    expect(renderer.render(input())).toBe(true);
    expect(renderer.missing).toBeGreaterThan(0);
    await expect.poll(() => renderer.missing, { timeout: 60_000 }).toBe(0);
    const [gx, gy] = pixelOf([-1.5, 0.6, 1.2]), looks = new Set<string>();
    for (const colorMode of ['material', 'solver-color', 'speed', 'load', 'error'] as const) {
      renderer.render(input({ colorMode }));
      looks.add((await read())(gx, gy).join());
    }
    expect(looks.size).toBe(5);
    renderer.render(input({ bloom: false }, { highlight: gem }));
    await expect.poll(() => renderer.missing, { timeout: 60_000 }).toBe(0);
    renderer.render(input({ bloom: false }));
    const without = await read();
    renderer.render(input({ bloom: false }, { highlight: gem }));
    const outlined = await read();
    let changed = 0;
    for (let x = gx - 30; x < gx + 30; x++) if (luma(without(x, gy)) !== luma(outlined(x, gy))) changed++;
    expect(changed).toBeGreaterThan(2);
    renderer.render(input({ antialias: false }));
    await expect.poll(() => renderer.missing, { timeout: 60_000 }).toBe(0);
    renderer.render(input({ renderScale: 0.5, ambientOcclusion: false, shadows: false, bloom: false, antialias: false }));
    renderer.render(input({ renderScale: 2 }));
    renderer.render(input({ bloom: false }));
    const plain = await read();
    renderer.render(input({ bloom: false, overlayContacts: true, overlayBvh: true, overlayJoints: true }, {
      lines: [{ a: [-2, 1, 0], b: [2, 1, 20], color: [1, 0, 0], width: 4 }], // passes behind the eye
      spheres: [{ center: [-1.5, 1, 0], radius: 0.5, color: [0, 0, 1], alpha: 1 }, { center: CAMERA.eye, radius: 1, color: [0, 1, 0], alpha: 0.2 }],
    }));
    const marked = await read();
    const [x, y] = pixelOf([-2, 1, 0]);
    expect(marked(x + 1, y)).not.toEqual(plain(x + 1, y));
    renderer.resize(100, 60);
    renderer.render(input());
    renderer.resize(W, H);
    world.generation++;
    [world.posesPrev, world.posesCurr] = [world.posesCurr, world.posesPrev];
    renderer.render(input());
    await device.queue.onSubmittedWorkDone();
    if (device.features.has('timestamp-query')) await expect.poll(() => renderer.gpuMs, { timeout: 10_000 }).toBeGreaterThan(0);
  });
});
