// Going back in time: the past is shown as it was, and a world that goes on from there does what it did before.
import { describe, expect, it } from 'vitest';
import { JOINT, JOINT_WORDS, POSE_WORDS, SPRING, SPRING_WORDS, SF } from '../../src/gpu/layout.ts';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { compiled } from '../../src/gpu/compile.ts';
import { GpuWorld } from '../../src/gpu/world.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { defaultOptions, findScene } from '../../src/scene/catalog.ts';
import type { SceneDesc } from '../../src/scene/types.ts';
import { FIXTURES } from '../fixtures.ts';
import { guardDevice, makeWorld, run, settledStats, snapshot, testGpu, wentBack, type Snapshot } from './worldRig.ts';

const build = (id: string, options: Record<string, number> = {}): SceneDesc => {
  if (id in FIXTURES) return FIXTURES[id]!();
  const def = findScene(id)!;
  return def.build({ ...defaultOptions(def), ...options });
};
const dynamic = (scene: SceneDesc): number[] => scene.bodies.flatMap((b, i) => (b.motion === 'dynamic' ? [i] : []));

/** Distances between the centres in two states, sorted. */
function apart(a: Snapshot, b: Snapshot, bodies: readonly number[]): { median: number; p95: number; most: number } {
  const d = bodies.map((i) => Math.hypot(...[0, 1, 2].map((c) => a.pos(i)[c]! - b.pos(i)[c]!))).sort((x, y) => x - y);
  return { median: d[d.length >> 1]!, p95: d[Math.floor(d.length * 0.95)]!, most: d.at(-1)! };
}
const energy = (scene: SceneDesc, s: Snapshot): number => dynamic(scene).reduce((sum, i) => sum + 0.5 * scene.bodies[i]!.mass * Math.hypot(...s.vel(i)) ** 2, 0);
const mm = (x: number): string => `${(x * 1000).toFixed(3)} mm`;

async function record(world: GpuWorld, from: number, to: number): Promise<Map<number, Snapshot>> {
  const states = new Map<number, Snapshot>();
  for (let t = from; t <= to; t++) {
    await run(world, 1);
    states.set(t, await snapshot(world));
  }
  return states;
}

describe('the past', () => {
  guardDevice();

  it('is shown to a hair as it was', async () => {
    const scene = build('a tower');
    const world = await makeWorld(scene);
    const states = await record(world, 1, 50);
    const { past } = world;
    expect([past.first, past.last]).toEqual([0, 50]);
    for (const tick of [3, 17, 31, 32, 33, 49]) {
      past.show(tick);
      expect(past.at).toBe(tick);
      const { device } = await testGpu();
      const count = scene.bodies.length;
      const shown = new Float32Array(await readBuffer(device, world.render.posesPrev, 0, count * POSE_WORDS * 4)), was = states.get(tick)!.poses;
      for (let i = 0; i < count * POSE_WORDS; i++) {
        if (i % POSE_WORDS === 3) continue;
        const sign = i % POSE_WORDS < 4 ? 1 : Math.sign(shown[(i - (i % 8)) + 7]! * was[(i - (i % 8)) + 7]!) || 1;
        expect(Math.abs(shown[i]! - sign * was[i]!)).toBeLessThan(3e-6);
      }
    }
  });

  const cases: [string, () => SceneDesc, number, { p95: number }][] = [
    ['a stack of blocks at rest', () => build('a tower'), 61, { p95: 2e-4 }],
    ['a wall while it breaks', () => build('wall'), 45, { p95: 0.02 }],
    ['a heavy pendulum', () => build('pendulum'), 53, { p95: 0.005 }],
    ['jointed bodies on a sheet', () => build('clothrain', { count: 300 }), 61, { p95: 0.05 }],
    ['a flag', () => build('flag'), 53, { p95: 0.03 }],
    ['soft bodies', () => build('soft blocks'), 54, { p95: 0.02 }],
  ];
  it.each(cases)('runs again like the first time: %s', async (_name, make, tick, limit) => {
    const scene = make(), bodies = dynamic(scene);
    const world = await makeWorld(scene);
    await run(world, tick - 1);
    const states = await record(world, tick, tick + 12);
    const again = new Map<number, ReturnType<typeof apart>>();
    const log: string[] = [];
    world.past.show(tick - 0.5);
    expect(world.past.resume()).toBe(tick);
    wentBack(world, tick);
    const back = await snapshot(world);
    expect(apart(back, states.get(tick)!, bodies).most).toBeLessThan(1e-5);
    for (let t = tick + 1; t <= tick + 12; t++) {
      await run(world, 1);
      const now = await snapshot(world);
      const d = apart(now, states.get(t)!, bodies);
      again.set(t, d);
      const [was, is] = [energy(scene, states.get(t)!), energy(scene, now)];
      if (t === tick + 1 || t === tick + 12) log.push(`+${t - tick}: ${mm(d.median)} ${mm(d.p95)} ${mm(d.most)} energy ${was.toFixed(2)} -> ${is.toFixed(2)} J`);
      expect(is).toBeLessThan(was * 1.1 + 0.02);
    }
    console.log(`${_name}: ${log.join('; ')}`);
    expect(again.get(tick + 12)!.p95).toBeLessThan(limit.p95);
  }, 600_000);

  it('gives back a wall that has fallen, and lets it stand or fall by another solver', async () => {
    const world = await makeWorld(build('wall'));
    await run(world, 60);
    expect((await settledStats(world)).brokenJoints).toBeGreaterThan(100);
    world.past.show(10);
    expect(world.stats.brokenJoints).toBe(0);
    world.setParams({ iterations: 6 });
    expect(world.past.resume()).toBe(11);
    expect(world.past.last).toBe(11);
    await run(world, 4);
    expect((await settledStats(world)).brokenJoints).toBe(0);
    expect(world.params.iterations).toBe(6);
  }, 600_000);

  it('knows what was cut, thrown in, linked and taken out', async () => {
    const b = new SceneBuilder();
    b.ground();
    b.cloth({
      origin: [-1, 2, -1], u: [0.15, 0, 0], v: [0, 0, 0.15], nx: 13, ny: 13, mass: 1, radius: 0.02, stretch: 2000, shear: 500, bend: 10,
      pin: (i) => i === 0 || i === 12, material: b.material({ color: [1, 1, 1] }),
    });
    const box = b.box([0.2, 0.2, 0.2], { at: [3, 0.2, 0] });
    const scene = b.build();
    const world = await makeWorld(scene);
    const { device } = await testGpu();
    const torn = async (): Promise<number> => {
      const u = new Uint32Array(await readBuffer(device, world.render.springs!, 0, world.render.springCount * SPRING_WORDS * 4));
      return Array.from({ length: scene.springs.length }, (_, i) => u[i * SPRING_WORDS + SPRING.flags]! & SF.BROKEN).filter(Boolean).length;
    };
    await run(world, 10);
    world.cut([0.02, 5, 0], [0.02, -5, -9], [0.02, -5, 9]);
    await run(world, 5); // 15
    const cutCount = await torn();
    expect(cutCount).toBeGreaterThan(5);
    const ball = world.spawn({ shape: { type: 'sphere', radius: 0.2 }, pos: [5, 1, 0] });
    await run(world, 5); // 20
    const at = (body: number) => ({ body, collider: 0, point: [0, 0, 0] as [number, number, number], local: [0, 0, 0] as [number, number, number], normal: [0, 1, 0] as [number, number, number], distance: 1, dynamic: true });
    expect(world.link(at(ball), at(box), 'rope')).toBe(scene.springs.length);
    await run(world, 5); // 25
    world.remove(box);
    await run(world, 5); // 30
    const { past } = world, count = world.bodyCount;

    past.show(27);
    expect(world.bodyCount).toBe(count);
    past.show(22);
    expect(world.bodyCount).toBe(count + 1);
    expect(world.render.springCount).toBe(scene.springs.length + 1);
    past.show(17);
    expect(world.render.springCount).toBe(scene.springs.length);
    expect(await torn()).toBe(cutCount);
    past.show(5);
    expect(world.bodyCount).toBe(count);
    expect(world.render.visualCount).toBe(scene.visuals.length);
    expect(await torn()).toBe(0);
    // Forward again as long as nothing has been done, then on from the middle.
    past.show(22);
    expect(world.bodyCount).toBe(count + 1);
    expect(past.resume()).toBe(23);
    await run(world, 20);
    expect(await torn()).toBe(cutCount);
    const s = await snapshot(world);
    expect(Math.hypot(...[0, 1, 2].map((c) => s.pos(ball)[c]! - s.pos(box)[c]!))).toBeLessThan(3);
    expect(s.pos(box)[1]).toBeGreaterThan(0.15);
  }, 600_000);

  it('gives a link that holds again the mass that hangs on it', async () => {
    const b = new SceneBuilder();
    b.ground();
    for (const x of [0, 2]) {
      const hook = b.box([0.1, 0.1, 0.1], { at: [x, 3, 0], motion: 'static' }), weight = b.box([0.2, 0.2, 0.2], { at: [x, 2, 0] });
      b.ball(hook, weight, [x, 2.5, 0]);
    }
    const world = await makeWorld(b.build());
    const { device } = await testGpu();
    const masses = async (): Promise<number[]> => {
      const f = new Float32Array(await readBuffer(device, world.render.joints!.buffer, 0, 2 * JOINT_WORDS * 4));
      return [0, 1].map((j) => f[j * JOINT_WORDS + JOINT.mass]!);
    };
    const cut = (x: number): void => world.cut([x, 2.5, -9], [x, 2.5, 9], [x + 0.5, 2.5, 0]);
    const [, whole] = await masses();
    expect(whole).toBeGreaterThan(1);
    await run(world, 4);
    cut(-0.01);
    await run(world, 8); // 12
    cut(1.99);
    await run(world, 8); // 20
    expect((await settledStats(world)).brokenJoints).toBe(2);
    expect(await masses()).toEqual([0, 0]);
    world.past.show(9);
    world.past.resume();
    wentBack(world, 10);
    await run(world, 6);
    expect((await settledStats(world)).brokenJoints).toBe(1);
    expect(await masses()).toEqual([0, whole]);
  });

  it('takes back one edit after the other, also while nothing runs', async () => {
    const b = new SceneBuilder();
    b.ground();
    b.box([0.2, 0.2, 0.2], { at: [0, 0.2, 0] });
    const world = await makeWorld(b.build());
    const ball = (x: number): number => world.spawn({ shape: { type: 'sphere', radius: 0.2 }, pos: [x, 0.2, 0] });
    const { past } = world;
    const zero = past.mark();
    ball(1);
    await run(world, 3);
    const first = past.mark();
    ball(2);
    const second = past.mark();
    ball(3);
    expect(world.bodyCount).toBe(4);
    expect(past.revert(second)).toBe(true);
    expect(world.bodyCount).toBe(3);
    expect((await snapshot(world)).pos(4)[0]).toBeCloseTo(2);
    await run(world, 5);
    expect(past.revert(second)).toBe(true);
    expect(world.bodyCount).toBe(3);
    expect(past.revert(first)).toBe(true);
    expect(world.bodyCount).toBe(2);
    expect(past.revert(second)).toBe(false);
    // An edit that no tick has seen yet survives a look at the past.
    ball(4);
    past.show(1);
    expect(world.bodyCount).toBe(2);
    past.show(3);
    past.resume();
    expect(world.bodyCount).toBe(3);
    expect(past.revert(zero)).toBe(true);
    expect(world.bodyCount).toBe(1);
  });

  it('takes the memory of the script along', async () => {
    const b = new SceneBuilder();
    b.ground();
    const counter = b.memory({ ticks: 0, seen: [] as number[] });
    b.script((rt) => {
      counter.ticks++;
      if (rt.tick % 5 === 0) counter.seen.push(rt.tick);
    });
    const world = await makeWorld(b.build());
    await run(world, 20);
    expect(counter).toEqual({ ticks: 20, seen: [0, 5, 10, 15] });
    world.past.show(11.5);
    expect(world.past.resume()).toBe(12);
    expect(counter).toEqual({ ticks: 12, seen: [0, 5, 10] });
    wentBack(world, 12);
    await run(world, 4);
    expect(counter).toEqual({ ticks: 16, seen: [0, 5, 10, 15] });
  });

  it('takes back the very first action, also in a world that was opened without waiting for all of it', async () => {
    const gpu = await testGpu(), world = await GpuWorld.open(gpu, build('a stack'));
    await world.ready;
    await compiled(gpu.device);
    await world.remembers;
    const { bodyCount, past } = world, mark = past.mark();
    world.spawn({ shape: { type: 'sphere', radius: 0.3 }, pos: [3, 1, 0] });
    expect(world.bodyCount).toBe(bodyCount + 1);
    expect(past.holds(mark)).toBe(true);
    expect(past.revert(mark)).toBe(true);
    expect(world.bodyCount).toBe(bodyCount);
    world.destroy();
  });

  it('loses its oldest seconds and not all of them when the graphics card is late to confirm a buffer', async () => {
    const world = await makeWorld(build('a stack')), { past } = world, { device } = await testGpu();
    await run(world, 40);
    expect(past.first).toBe(0);
    let confirm = (): void => {};
    const late = new Promise<void>((resolve) => { confirm = resolve; }), pop = device.popErrorScope;
    device.popErrorScope = async () => {
      const error = await pop.call(device);
      await late;
      return error;
    };
    try {
      await run(world, 40);
    } finally {
      device.popErrorScope = pop;
    }
    expect(past.last).toBe(80);
    expect(past.last - past.first).toBeGreaterThanOrEqual(32);
    confirm();
    await run(world, 40);
    expect(past.last).toBe(120);
    expect(past.last - past.first).toBeGreaterThanOrEqual(72);
    past.show(90.5);
    expect(past.resume()).toBe(91);
  });

  it('also begins after things have come to touch, as in the application, where what records it is compiled last', async () => {
    const world = await makeWorld(build('a tower'));
    Object.defineProperty(world, 'recording', { configurable: true, get: () => false });
    await run(world, 20);
    expect(world.past.last).toBeLessThan(world.past.first);
    delete (world as unknown as Record<string, unknown>)['recording'];
    for (let i = 0; i < 12; i++) await run(world, 4);
    const { past } = world;
    expect(past.last).toBe(68);
    // The first ticks may go by before the device has confirmed the memory.
    expect(past.last - past.first).toBeGreaterThan(30);
    past.show(59.5);
    expect(past.resume()).toBe(60);
    wentBack(world, 60);
  });

  it('is as long as the memory allows', async () => {
    const world = await makeWorld(build('a tower'));
    await run(world, 100);
    expect(world.past.first).toBe(0);
    expect(world.past.last).toBe(100);
  });
});
