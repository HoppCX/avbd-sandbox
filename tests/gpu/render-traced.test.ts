import { afterEach, describe, expect, test } from 'vitest';
import type { GpuContext } from '../../src/gpu/device.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { BF, NONE } from '../../src/gpu/layout.ts';
import { add, cameraFrame, cross, dot, normalize, scale, sub, transformPoint } from '../../src/render/math.ts';
import { Renderer } from '../../src/render/renderer.ts';
import { THEMES } from '../../src/render/theme.ts';
import { DEFAULT_VIEW, type CameraState, type FrameInput, type ViewSettings } from '../../src/render/types.ts';
import { hullOf, placedHull } from '../../src/math/hull.ts';
import type { Quat, Vec3 } from '../../src/scene/types.ts';
import { SyntheticWorld, axisAngle, type SyntheticRenderWorld } from '../../tools/render-demo/synthetic.ts';
import { deviceErrors, testCanvas, testDevice } from './helpers.ts';

const W = 160, H = 100;
const { sun, sunTan } = THEMES.day.lighting;
/** Looks straight down from 5 m, so that a pixel is about 3 cm and shadows on the ground can be measured. */
const ABOVE: CameraState = { eye: [0, 5, 0], target: [0, 0, 0], up: [0, 0, -1], fov: 0.6 };

afterEach(() => { expect(deviceErrors).toEqual([]); });

/** One renderer for all tests, whose textures can be read back by label. */
let shared: Promise<Rig> | undefined;
interface Rig { device: GPUDevice; renderer: Renderer; textures: Map<string, GPUTexture>; live: Set<GPUTexture | GPUBuffer> }
function rig(): Promise<Rig> {
  return (shared ??= (async () => {
    const device = await testDevice();
    const textures = new Map<string, GPUTexture>(), live = new Set<GPUTexture | GPUBuffer>();
    const watch = <T extends GPUTexture | GPUBuffer>(made: T): T => {
      live.add(made);
      const destroy = made.destroy.bind(made);
      made.destroy = (): undefined => { live.delete(made); destroy(); };
      return made;
    };
    const makeTexture = device.createTexture.bind(device), makeBuffer = device.createBuffer.bind(device);
    device.createTexture = (d) => {
      const readable = d.format === 'rgba16float' && (d.sampleCount ?? 1) === 1;
      const texture = watch(makeTexture(readable ? { ...d, usage: d.usage | GPUTextureUsage.COPY_SRC } : d));
      if (d.label) textures.set(d.label, texture);
      return texture;
    };
    device.createBuffer = (d) => watch(makeBuffer(d));
    const adapter = (await navigator.gpu.requestAdapter())!;
    const gpu: GpuContext = { adapter, device, timestamps: false, adapterName: 'test' };
    const renderer = await Renderer.create(gpu, testCanvas(device, W, H).canvas);
    await renderer.prepareTracing();
    return { device, renderer, textures, live };
  })());
}

const input = (camera: CameraState, view: Partial<ViewSettings> = {}, rest: Partial<FrameInput> = {}): FrameInput =>
  ({ camera, alpha: 1, time: 0, view: { ...DEFAULT_VIEW, lighting: 'traced', bloom: false, ...view }, reveal: Infinity, highlight: -1, lines: [], spheres: [], ...rest });

const half = (x: number): number => {
  const e = (x >> 10) & 31, m = (x & 1023) / 1024;
  return (x & 0x8000 ? -1 : 1) * (e === 0 ? m * 2 ** -14 : (1 + m) * 2 ** (e - 15));
};

/** Two channels of a screen texture at world points: by default key light and ambient visibility, as the lit shaders will read them. */
async function visibility(r: Rig, camera: CameraState, label = 'visibility', channel = 0): Promise<(p: Vec3) => { sun: number; sky: number }> {
  const texture = r.textures.get(label)!, { width, height } = texture, stride = Math.ceil((width * 8) / 256) * 256;
  const buffer = r.device.createBuffer({ size: stride * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  const enc = r.device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: stride }, [width, height]);
  r.device.queue.submit([enc.finish()]);
  const words = new Uint16Array(await readBuffer(r.device, buffer));
  buffer.destroy();
  const matrix = cameraFrame(camera, W / H).viewProj;
  return (p) => {
    const c = transformPoint(matrix, p);
    const x = Math.floor((c[0] / c[3] * 0.5 + 0.5) * width), y = Math.floor((0.5 - c[1] / c[3] * 0.5) * height);
    if (x < 0 || y < 0 || x >= width || y >= height) throw new Error(`${p.join()} is not in view`);
    const at = (y * stride) / 2 + x * 4;
    return { sun: half(words[at + channel]!), sky: half(words[at + channel + 1]!) };
  };
}

async function show(r: Rig, source: SyntheticWorld, cylinders?: 'cylinder'): Promise<SyntheticRenderWorld> {
  const world = source.build(r.device);
  await world.buildTree(cylinders);
  r.renderer.setWorld(world);
  return world;
}

/** Draws until the averages have settled. */
async function settle(r: Rig, frame: FrameInput, frames = 80): Promise<void> {
  for (let i = 0; i < frames; i++) r.renderer.render(frame);
  await r.device.queue.onSubmittedWorkDone();
}

// ---------------------------------------------------------------------------------------------------------- brute-force reference

type Solid = { type: 'box'; half: Vec3; pos: Vec3; rot: Quat } | { type: 'sphere'; radius: number; pos: Vec3; rot?: Quat }
  | { type: 'hull'; points: Vec3[]; pos: Vec3; rot: Quat } | { type: 'cylinder'; radius: number; halfLength: number; pos: Vec3; rot: Quat };

const turn = (q: Quat, v: Vec3): Vec3 => {
  const u: Vec3 = [q[0], q[1], q[2]], t = scale(cross(u, v), 2);
  return add(add(v, scale(t, q[3])), cross(u, t));
};

/** Distance at which a ray enters a solid, or Infinity. */
function enter(s: Solid, o: Vec3, d: Vec3): number {
  if (s.type === 'sphere') {
    const m = sub(o, s.pos), b = dot(m, d), disc = b * b - dot(m, m) + s.radius ** 2;
    const t = -b - Math.sqrt(disc);
    return disc >= 0 && t >= 0 ? t : Infinity;
  }
  const back: Quat = [-s.rot[0], -s.rot[1], -s.rot[2], s.rot[3]];
  const lo = turn(back, sub(o, s.pos)), ld = turn(back, d);
  let near = -Infinity, far = Infinity;
  if (s.type === 'hull') {
    for (const { normal, offset } of hullOf(s.points).faces) {
      const speed = dot(normal, ld), t = (offset - dot(normal, lo)) / speed;
      if (speed < 0) near = Math.max(near, t); else far = Math.min(far, t);
    }
    return near >= 0 && near <= far ? near : Infinity;
  }
  if (s.type === 'cylinder') {
    const a = ld[0] ** 2 + ld[2] ** 2, b = lo[0] * ld[0] + lo[2] * ld[2], disc = b * b - a * (lo[0] ** 2 + lo[2] ** 2 - s.radius ** 2);
    if (disc < 0) return Infinity;
    const caps = [(-s.halfLength - lo[1]) / ld[1], (s.halfLength - lo[1]) / ld[1]];
    near = Math.max(Math.min(...caps), (-b - Math.sqrt(disc)) / a); far = Math.min(Math.max(...caps), (-b + Math.sqrt(disc)) / a);
    return near >= 0 && near <= far ? near : Infinity;
  }
  for (let k = 0; k < 3; k++) {
    const a = (-s.half[k]! - lo[k]!) / ld[k]!, b = (s.half[k]! - lo[k]!) / ld[k]!;
    near = Math.max(near, Math.min(a, b)); far = Math.min(far, Math.max(a, b));
  }
  return near >= 0 && near <= far ? near : Infinity;
}

/** What the renderer approximates, by exhaustive sampling over a patch of ground as large as a pixel. */
function reference(solids: readonly Solid[], p: Vec3, pixel: number, reach: number): { sun: number; sky: number } {
  const t = normalize(cross(sun, [0, 0, 1])), b = cross(sun, t);
  const n = 40;
  let lit = 0, open = 0;
  for (let i = 0; i < n * n; i++) {
    const u = (i % n + 0.5) / n, v = (Math.floor(i / n) + 0.5) / n;
    const at = (k: number): number => (i * k) % 1; // two further dimensions, evenly spread
    const o: Vec3 = [p[0] + (at(0.7548776662) - 0.5) * pixel, p[1] + 1e-5, p[2] + (at(0.5698402910) - 0.5) * pixel];
    const r = Math.sqrt(u) * sunTan, a = 2 * Math.PI * v;
    const towards = normalize(add(sun, add(scale(t, r * Math.cos(a)), scale(b, r * Math.sin(a)))));
    if (solids.every((s) => enter(s, o, towards) === Infinity)) lit++;
    const h = Math.sqrt(u), up: Vec3 = [h * Math.cos(a), Math.sqrt(1 - u), h * Math.sin(a)];
    open += Math.min(...solids.map((s) => Math.min(1, enter(s, o, up) / reach)));
  }
  return { sun: lit / n ** 2, sky: open / n ** 2 };
}

/** The renderer brightens near-black cracks a little, as light bouncing around in them would. */
const brighten = (open: number): number => open + 0.2 * (1 - open) ** 3;

/** A crooked block with a slanted top, as a hull in its own frame. */
const BLOCK = placedHull([[-0.3, 0, -0.2], [0.3, 0, -0.25], [0.25, 0, 0.25], [-0.3, 0, 0.2], [-0.2, 0.5, -0.15], [0.2, 0.3, -0.2], [0.15, 0.25, 0.15], [-0.25, 0.45, 0.1]]);
const TENT = placedHull([[-0.35, 0, -0.25], [0.35, 0, -0.25], [0.35, 0, 0.25], [-0.35, 0, 0.25], [0, 0.2, 0]]);

const SETS: Record<string, Solid[]> = {
  'boxes and balls': [
    { type: 'box', half: [0.25, 0.25, 0.25], pos: [-0.9, 0.25, 0.5], rot: axisAngle([0, 1, 0], 0.4) },        // stands on the ground
    { type: 'box', half: [0.4, 0.03, 0.2], pos: [0.2, 1.3, 0.2], rot: axisAngle([0.2, 1, 0], 0.7) },          // floats high above it
    { type: 'sphere', radius: 0.2, pos: [-0.6, 0.2, -0.5] },
  ],
  'hulls and coins': [
    { type: 'hull', points: BLOCK.shape.points, pos: add([-0.9, 0, 0.5], BLOCK.pos), rot: BLOCK.rot },
    { type: 'hull', points: TENT.shape.points, pos: [0.2, 1.3, 0.2], rot: axisAngle([0.2, 1, 0], 0.7) },
    { type: 'cylinder', radius: 0.3, halfLength: 0.02, pos: [-0.7, 0.5, -0.6], rot: axisAngle([1, 0, 0.3], 0.5) },
    { type: 'cylinder', radius: 0.25, halfLength: 0.02, pos: [1, 0.02, -0.7], rot: [0, 0, 0, 1] },
  ],
};
const populate = (w: SyntheticWorld, solids: readonly Solid[]): void => { const m = w.material('#dddddd'); for (const { pos, rot, ...shape } of solids) w.add(shape, m, pos, rot); };

describe('traced lighting', () => {
  test.each(Object.entries(SETS))('%s: soft shadows and ambient occlusion match exhaustive sampling, close to contacts and far from them', async (_, solids) => {
    const r = await rig();
    const w = new SyntheticWorld();
    populate(w, solids);
    await show(r, w, 'cylinder');
    // Shapes that collide as they are drawn all hang in the tree of the physics. The count takes a frame or two to come back.
    await settle(r, input(ABOVE), 2);
    // What draws hulls is compiled when the first of them is there, and the picture goes without them until then.
    await expect.poll(() => r.renderer.missing, { timeout: 60_000 }).toBe(0);
    await settle(r, input(ABOVE), 2);
    await expect.poll(() => r.renderer.debug.traced!.debug.scene.debug.loose, { timeout: 10_000 }).toBe(0);
    await settle(r, input(ABOVE), 260);
    const at = await visibility(r, ABOVE);
    const pixel = (2 * 5 * Math.tan(0.3)) / H, reach = 5 * 0.3;
    let worst = { sun: 0, sky: 0 }, soft = 0, compared = 0;
    for (let z = -1.2; z <= 1.2; z += 0.1) {
      for (let x = -1.8; x <= 1.8; x += 0.1) {
        // Centre of the pixel this point falls into.
        const q: Vec3 = [(Math.floor(x / pixel) + 0.5) * pixel, 0, (Math.floor(z / pixel) + 0.5) * pixel];
        const eye = sub(ABOVE.eye, q), far = Math.hypot(...eye);
        // Skip whatever a solid hides from the camera, with a margin for pixels it only touches. From just below, so that what stands on it counts.
        if (solids.some((s) => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([i, j]) => enter(s, add(q, [i! * pixel, -1e-3, j! * pixel]), scale(eye, 1 / far)) < Infinity))) continue;
        const want = reference(solids, q, pixel, reach), got = at(q);
        compared++;
        if (want.sun > 0.1 && want.sun < 0.9) soft++;
        worst = { sun: Math.max(worst.sun, Math.abs(got.sun - want.sun)), sky: Math.max(worst.sky, Math.abs(got.sky - brighten(want.sky))) };
      }
    }
    expect(compared).toBeGreaterThan(500);
    expect(soft).toBeGreaterThan(20);
    expect(worst.sun).toBeLessThan(0.08);
    expect(worst.sky).toBeLessThan(0.06);
  });

  test('hulls are drawn exactly where their planes are, and their shadows agree with those of rays', async () => {
    const r = await rig();
    const w = new SyntheticWorld(), solids = SETS['hulls and coins']!;
    populate(w, solids);
    await show(r, w, 'cylinder');
    const camera: CameraState = { eye: [1.2, 2.2, 2.6], target: [-0.2, 0.4, 0], up: [0, 1, 0], fov: 0.7 }, frame = input(camera, { lighting: 'raster', antialias: false });
    // The first frame asks for the pipelines of hulls and goes without them.
    r.renderer.render(frame);
    await expect.poll(() => r.renderer.missing, { timeout: 60_000 }).toBe(0);
    r.renderer.render(frame);
    const cam = cameraFrame(camera, W / H), texture = await visibility(r, camera, 'visibility', 1);
    let seen = 0, wrong = 0;
    const depthAt = (x: number, y: number): number => {
      const nx = (x / W) * 2 - 1, ny = 1 - (y / H) * 2;
      const d = [0, 1, 2].map((i) => cam.forward[i]! + nx * cam.tanX * cam.right[i]! + ny * cam.tanY * cam.up[i]!) as Vec3, long = Math.hypot(...d);
      return Math.min(...solids.map((s) => enter(s, camera.eye, scale(d, 1 / long)) / long), d[1] < 0 ? -camera.eye[1] / d[1] : Infinity);
    };
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      // Not where the outline goes through the pixel: there the 80 sides of a coin and rounding may decide otherwise.
      const near = [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7]].map(([i, j]) => depthAt(x + i!, y + j!)), want = near[0]!;
      if (!Number.isFinite(want) || Math.max(...near) - Math.min(...near) > 0.008 * want) continue;
      const nx = ((x + 0.5) / W) * 2 - 1, ny = 1 - ((y + 0.5) / H) * 2;
      const p = add(camera.eye, scale([0, 1, 2].map((i) => cam.forward[i]! + nx * cam.tanX * cam.right[i]! + ny * cam.tanY * cam.up[i]!) as Vec3, want));
      if (p[1] > 1e-3) seen++;
      if (Math.abs(texture(p).sky - want) > 2e-3 * want) wrong++;
    }
    expect(seen).toBeGreaterThan(1000);
    expect(wrong).toBe(0);

    r.renderer.render(input(ABOVE, { lighting: 'raster' }));
    const mapped = await visibility(r, ABOVE), pixel = (2 * 5 * Math.tan(0.3)) / H;
    let dark = 0, off = 0;
    for (let z = -1.2; z <= 1.2; z += 0.08) for (let x = -1.8; x <= 1.8; x += 0.06) {
      const q: Vec3 = [x, 0, z], eye = sub(ABOVE.eye, q), far = Math.hypot(...eye);
      const around = [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]].map(([i, j]) => add(q, [i! * pixel, -1e-3, j! * pixel]));
      if (solids.some((s) => around.some((o) => enter(s, o, scale(eye, 1 / far)) < Infinity))) continue;
      const want = reference(solids, q, 3 * pixel, 1.5).sun;
      if (want > 0 && want < 1) continue;
      if (want === 0) dark++;
      if (Math.abs(mapped(q).sun - want) > 0.05) off++;
    }
    expect(dark).toBeGreaterThan(20);
    expect(off).toBe(0);
  });

  test('things that move leave neither shadow nor history behind, and things that rest keep theirs', async () => {
    const r = await rig();
    const w = new SyntheticWorld(), m = w.material('#dddddd');
    const mover = w.box([0.25, 0.25, 0.25], m, [-1, 0.6, 0]);
    w.box([0.2, 0.2, 0.2], m, [1.2, 0.2, -0.9]);
    const world = await show(r, w);
    await settle(r, input(ABOVE), 30);
    // Where the ray towards the middle of the sun would meet the ground, for a box at height 0.6.
    const under = (x: number): Vec3 => [x - (sun[0] / sun[1]) * 0.6, 0, -(sun[2] / sun[1]) * 0.6];
    let at = await visibility(r, ABOVE);
    expect(at(under(-1)).sun).toBeLessThan(0.02);
    expect(at(under(0.2)).sun).toBeGreaterThan(0.98);

    // 1.2 m in one frame: nothing on the ground may remember.
    w.positions[mover] = [0.2, 0.6, 0];
    world.updatePoses();
    await settle(r, input(ABOVE), 2);
    at = await visibility(r, ABOVE);
    expect(at(under(-1)).sun).toBeGreaterThan(0.9);
    expect(at(under(0.2)).sun).toBeLessThan(0.1);

    // At 3 m/s, or 5 cm per frame, the edges of the shadow lag by a frame or two, and nothing trails behind them.
    for (let i = 1; i <= 12; i++) {
      w.positions[mover] = [0.2 - i * 0.05, 0.6, 0];
      world.updatePoses();
      r.renderer.render(input(ABOVE));
    }
    at = await visibility(r, ABOVE);
    const [cx, , cz] = under(0.2 - 12 * 0.05);
    expect(at([cx, 0, cz]).sun).toBeLessThan(0.05);
    const edge = 0.25 * (1 + Math.abs(sun[0] / sun[1])); // a box throws its own height as well
    expect(at([cx - edge + 0.1, 0, cz]).sun).toBeLessThan(0.3);
    // Behind it the light comes back over half a penumbra, which the size of the sun decides, and the frame and a half that the shadow lags.
    const penumbra = (sunTan * 0.85) / sun[1] ** 2;
    expect(at([cx + edge + penumbra + 0.07, 0, cz]).sun).toBeGreaterThan(0.85);
    expect(at([cx + edge + 0.25, 0, cz]).sun).toBeGreaterThan(0.97);

    // Rays behind the averages: many on the box itself, whose light did not change, although it travels across the screen.
    const rays = await visibility(r, ABOVE, r.renderer.debug.traced!.debug.lightLabel, 2);
    expect(rays([1.2, 0.4, -0.9]).sun).toBeGreaterThan(20);   // at rest
    expect(rays([w.positions[mover]![0], 0.85, 0]).sun).toBeGreaterThanOrEqual(4);
  });

  test('a picture at rest settles and all but stops sending rays', async () => {
    const r = await rig();
    const w = new SyntheticWorld(), m = w.material('#dddddd');
    w.box([0.25, 0.25, 0.25], m, [0, 0.25, 0]);
    const world = await show(r, w);
    const queued = async (): Promise<number> => new Uint32Array(await readBuffer(r.device, r.renderer.debug.traced!.debug.queueInfo))[3]!;
    r.renderer.render(input(ABOVE));
    expect(await queued()).toBeCloseTo((W * H) / 4, -3); // scouts only, whatever the picture demands
    await settle(r, input(ABOVE), r.renderer.settleFrames);
    // A tile that finds the faintest rim of a penumbra late in the day takes another round. All others are done.
    expect(await queued()).toBeLessThan(0.02 * W * H);
    // The camera may move: known surfaces keep what they know, and only the rim of the picture is new.
    const nudged = { ...ABOVE, eye: [0.1, 5, 0] as Vec3, target: [0.1, 0, 0] as Vec3 };
    r.renderer.render(input(nudged));
    const after = await queued();
    expect(after).toBeGreaterThan(0);
    expect(after).toBeLessThan(0.2 * W * H);
    w.positions[0] = [0, 0.26, 0];
    world.updatePoses();
    r.renderer.render(input(nudged));
    expect(await queued()).toBeGreaterThan((W * H) / 5);
  });

  test('whatever is drawn casts a shadow, and nothing else does', async () => {
    const r = await rig();
    const w = new SyntheticWorld(), m = w.material('#dddddd');
    const foot = (p: Vec3): Vec3 => [p[0] - (sun[0] / sun[1]) * p[1], 0, p[2] - (sun[2] / sun[1]) * p[1]];
    const h = 0.4;
    // Drawn as a ring and a cylinder, while the colliders are capsules and a box.
    w.add({ type: 'torus', radius: 0.25, tube: 0.06 }, m, [-1.6, h, -0.7]);
    w.add({ type: 'cylinder', radius: 0.25, halfLength: 0.02 }, m, [-0.8, h, -0.7]);
    // A cloth with a hole torn into it, a rope, a coil spring, and a body that was removed.
    const cloth = w.sheet(8, 8, m, (u, v) => [u * 0.8 - 0.4 + 0.2, h, v * 0.8 - 0.4 - 0.7]);
    const a = w.body([1, h, -0.7]), b = w.body([1.6, h, -0.7]), c = w.body([1, h, 0]), d = w.body([1.6, h, 0]);
    w.spring(a, b, 0.05, m, 'rope'); w.spring(c, d, 0.012, m, 'spring', 0.4); w.spring(a, a, 0, m);
    w.springs[2]!.broken = true;
    const holes = new Set([2 * (3 * 8 + 3), 2 * (3 * 8 + 3) + 1, 2 * (3 * 8 + 4), 2 * (3 * 8 + 4) + 1, 2 * (4 * 8 + 3), 2 * (4 * 8 + 3) + 1, 2 * (4 * 8 + 4), 2 * (4 * 8 + 4) + 1]);
    w.sheets[0]!.tears = Array.from({ length: 8 * 8 * 2 * 3 }, (_, i) => (holes.has(Math.floor(i / 3)) ? 2 : NONE));
    w.box([0.2, 0.02, 0.2], m, [-1.2, h, 0.5], undefined, BF.DEAD | BF.DYNAMIC);
    await show(r, w);
    await settle(r, input(ABOVE), 90);
    const at = await visibility(r, ABOVE);
    const sunAt = (x: number, z: number): number => at(foot([x, h, z])).sun;
    expect(sunAt(-1.6, -0.7)).toBeGreaterThan(0.95);                        // through the ring
    expect(sunAt(-1.35, -0.7)).toBeLessThan(0.05);                          // its tube
    expect(sunAt(-0.8, -0.7)).toBeLessThan(0.02);
    expect(sunAt(-0.8 + 0.22, -0.7 + 0.22)).toBeGreaterThan(0.95);          // a corner the box collider has and the cylinder has not
    expect(sunAt(0.2 - 0.3, -0.7 - 0.3)).toBeLessThan(0.02);
    expect(sunAt(0.2, -0.7)).toBeGreaterThan(0.95);                         // through the hole
    expect(sunAt(1.3, -0.7)).toBeLessThan(0.1);
    const coil = Array.from({ length: 30 }, (_, i) => sunAt(1.1 + i * 0.014, 0));
    expect(Math.min(...coil)).toBeLessThan(0.75);                           // wire and gaps
    expect(coil.reduce((x, y) => x + y) / 30).toBeGreaterThan(0.5);
    expect(sunAt(-1.2, 0.5)).toBeGreaterThan(0.98);
    // Lit from below its smooth normals, the cloth has no pattern of facets on it.
    for (let i = 0; i < 20; i++) expect(at([-0.1 + i * 0.01, h, -1]).sun).toBeGreaterThan(0.98);
    void cloth;
    // Only the two visuals without a collider of their shape went to the second tree, next to springs and triangles.
    await expect.poll(() => r.renderer.debug.traced!.debug.scene.debug.loose, { timeout: 10_000 }).toBe(2);
  });

  test('worlds without a tree get shadow maps, and switching back and forth neither leaks nor leaves traces', async () => {
    const r = await rig();
    const w = new SyntheticWorld(), m = w.material('#dddddd');
    w.box([0.25, 0.25, 0.25], m, [0, 0.25, 0]);
    w.sheet(4, 4, m, (u, v) => [u + 0.5, 0.5, v]);
    const world = await show(r, w), tree = world.bvh;
    r.renderer.render(input(ABOVE, { lighting: 'raster' }));
    const raster = await visibility(r, ABOVE);
    const points = Array.from({ length: 60 }, (_, i): Vec3 => [-1.5 + i * 0.05, 0, 0.1]);
    const before = points.map(raster);
    expect(r.renderer.debug.traced).toBeNull();
    expect(r.renderer.settleFrames).toBe(8);

    world.bvh = null;
    r.renderer.render(input(ABOVE));
    expect(r.renderer.debug.traced).toBeNull();
    expect(points.map(await visibility(r, ABOVE))).toEqual(before);

    world.bvh = tree;
    // The stand-in canvas makes a nameless picture for every size and never frees it.
    const held = (): number => [...r.live].filter((made) => made.label !== '').length;
    const counts: number[] = [];
    for (let i = 0; i < 6; i++) {
      r.renderer.render(input(ABOVE));
      expect(r.renderer.debug.traced).not.toBeNull();
      r.renderer.render(input(ABOVE, { antialias: false, shadows: i % 2 === 0, ambientOcclusion: i % 3 > 0 }));
      r.renderer.resize(W + 16 * (i % 2), H);
      r.renderer.render(input(ABOVE, { theme: 'night', renderScale: 1.5 }));
      r.renderer.resize(W, H);
      r.renderer.render(input(ABOVE, { lighting: 'raster' }));
      await r.device.queue.onSubmittedWorkDone();
      counts.push(held());
    }
    // One staging buffer may still join while its predecessor is being read.
    expect(counts[5]! - counts[1]!).toBeLessThanOrEqual(1);
    expect(points.map(await visibility(r, ABOVE))).toEqual(before);
  });

  test('needs no more memory than it uses, and goes on with fewer pixels when there is not enough', async () => {
    const r = await rig();
    const w = new SyntheticWorld(), m = w.material('#dddddd');
    const box = w.box([0.25, 0.25, 0.25], m, [0, 0.25, 0]);
    await show(r, w);
    const BYTES: Partial<Record<GPUTextureFormat, number>> = { rgba16float: 8, rg32uint: 8, depth32float: 4, r32float: 4, rgba8snorm: 4, rg16uint: 4, r8unorm: 1, rgba8unorm: 4 };
    const labels = (): string[] => [...r.live].map((made) => made.label);
    /** Of everything whose size follows that of the picture, per pixel. */
    const perPixel = (): number => {
      let bytes = 0;
      for (const made of r.live) {
        if (made.label === 'ray queue') bytes += (made as GPUBuffer).size;
        if (!('format' in made) || made.label === '' || made.label === 'shadow cascades' || made.label === 'coarse shadow') continue;
        expect(BYTES[made.format], made.format).toBeDefined();
        bytes += made.width * made.height * made.sampleCount * BYTES[made.format]!;
      }
      return bytes / (r.textures.get('scene')!.width * r.textures.get('scene')!.height);
    };
    r.renderer.resize(W * 2, H * 2);
    r.renderer.render(input(ABOVE, { lighting: 'raster' }));
    expect(perPixel()).toBeLessThan(94); // four of them for the light between neighbours
    expect(labels()).toContain('shadow cascades');
    r.renderer.render(input(ABOVE, { lighting: 'raster', shadows: false }));
    expect(labels()).not.toContain('shadow cascades');
    r.renderer.render(input(ABOVE));
    expect(perPixel()).toBeLessThan(161);
    expect(labels()).not.toContain('shadow cascades');
    expect(labels()).not.toContain('outline mask');
    r.renderer.render(input(ABOVE, {}, { highlight: box }));
    expect(labels()).toContain('outline mask');
    r.renderer.resize(W, H);

    const pop = r.device.popErrorScope.bind(r.device), warn = console.warn, told: string[] = [], sizes: [number, number][] = [];
    const pixels = (): number => r.textures.get('scene')!.width * r.textures.get('scene')!.height;
    // FEWEST_PIXELS leaves small pictures alone.
    r.renderer.resize(800, 500);
    console.warn = (text: string) => { told.push(text); };
    r.renderer.onShortage = (...size) => { sizes.push(size); };
    r.device.popErrorScope = async () => { await pop(); return pixels() > 250_000 ? new GPUOutOfMemoryError('pretended') : null; };
    try {
      r.renderer.render(input(ABOVE));
      await expect.poll(() => sizes.length, { timeout: 10_000 }).toBe(1);
      expect(pixels() / 200_000).toBeCloseTo(1, 1);
      expect(sizes[0]).toEqual([r.textures.get('scene')!.width, r.textures.get('scene')!.height]);
      expect(told).toHaveLength(1);
      expect(r.renderer.debug.traced).not.toBeNull();
      r.renderer.render(input(ABOVE));
      expect(pixels() / 200_000).toBeCloseTo(1, 1);
    } finally {
      r.device.popErrorScope = pop;
      r.renderer.onShortage = null;
      console.warn = warn;
      r.renderer.resize(W, H);
    }
  });
});
