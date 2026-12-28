// The Lab's engine room: scenes joined side by side, solvers behind messages, and the clock that never falls behind.
import { describe, expect, it, vi } from 'vitest';
import { CpuWorld } from '../../src/cpu/world.ts';
import { LabClient, shareOut } from '../../src/lab/client.ts';
import { LabController, metricsOf } from '../../src/lab/controller.ts';
import { FIGURES } from '../../src/lab/figures.ts';
import { buildFigure } from '../../src/lab/merge.ts';
import { createGauge } from '../../src/lab/metrics.ts';
import { layoutFrame, POSE_STRIDE, STAT, type FromWorker, type ToWorker, type VariantJob } from '../../src/lab/protocol.ts';
import { LabSession } from '../../src/lab/session.ts';
import type { FigureDef } from '../../src/lab/types.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { SceneDesc, Vec3 } from '../../src/scene/types.ts';
import { chainScene, LINKS, testFigure } from './lab-figure.ts';

const open = async (def: FigureDef): Promise<{ client: LabClient; lab: LabController }> => {
  const built = buildFigure(def);
  const client = await LabClient.open(built, metricsOf(def), { mode: 'inline' });
  return { client, lab: new LabController(built, client) };
};
const run = (client: LabClient, ticks: number): void => { for (let i = 0; i < ticks; i++) expect(client.advance()).toBe(true); };

describe('joining scenes', () => {
  const built = buildFigure(testFigure());

  it('moves every body by its variant\u2019s offset and nothing else', () => {
    for (const v of built.variants) {
      v.scene.bodies.forEach((b, i) => {
        const { pos, ...rest } = built.scene.bodies[v.bodies.start + i]!, { pos: before, ...restBefore } = b;
        expect(pos).toEqual([before[0] + v.def.offset[0], before[1], before[2]]);
        expect(rest).toEqual(restBefore);
      });
    }
  });

  it('shifts every index into its own variant', () => {
    const { scene, variants } = built;
    expect(scene.bodies).toHaveLength(3 * variants[0]!.scene.bodies.length);
    variants.forEach((v) => {
      const inside = (body: number): boolean => body >= v.bodies.start && body < v.bodies.start + v.bodies.count;
      v.scene.joints.forEach((j, i) => {
        const merged = scene.joints[v.joints.start + i]!;
        expect([merged.bodyA - v.bodies.start, merged.bodyB - v.bodies.start]).toEqual([j.bodyA, j.bodyB]);
        expect(inside(merged.bodyA) && inside(merged.bodyB)).toBe(true);
      });
    });
    const per = variants[0]!.scene.colliders.length;
    scene.colliders.forEach((c, i) => {
      const from = variants[0]!.scene.colliders[i % per]!;
      expect(c.body).toBe(from.body + Math.floor(i / per) * variants[0]!.bodies.count);
    });
  });

  it('keeps collision families of different variants apart', () => {
    const families = built.variants.map((v) => new Set(built.scene.colliders.filter((c) => c.family > 0 && c.body >= v.bodies.start && c.body < v.bodies.start + v.bodies.count).map((c) => c.family)));
    families.forEach((a, i) => families.slice(i + 1).forEach((b) => expect([...a].some((f) => b.has(f))).toBe(false)));
  });

  it('gives every variant its colour and stores shared materials once', () => {
    const color = (body: number): Vec3 => built.scene.materials[built.scene.visuals.find((v) => v.body === body)!.material]!.color;
    built.variants.forEach((v) => {
      const hex = `#${color(v.bodies.start + (v.marks.ball as readonly number[])[0]!).map((c) => Math.round(255 * c).toString(16).padStart(2, '0')).join('')}`;
      expect(hex).toBe(v.def.color);
    });
    const keys = built.scene.materials.map((m) => JSON.stringify(m));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('shifts the bodies, springs and material of a cloth', () => {
    const cloth = (): { scene: SceneDesc } => {
      const b = new SceneBuilder();
      b.box([1, 1, 1], { at: [0, 5, 0] });
      b.cloth({ origin: [0, 2, 0], u: [0.2, 0, 0], v: [0, 0, 0.2], nx: 3, ny: 3, mass: 1, radius: 0.05, stretch: 100, shear: 10, bend: 0, tear: 2, material: b.material({ color: [0, 1, 0] }) });
      return { scene: b.build() };
    };
    const { scene, variants } = buildFigure(testFigure({ build: cloth }));
    const alone = variants[0]!.scene;
    expect(alone.surfaces).toHaveLength(1);
    expect(scene.surfaces).toHaveLength(3);
    scene.surfaces.forEach((s, i) => {
      expect(Array.from(s.triangles, (t) => t - variants[i]!.bodies.start)).toEqual(Array.from(alone.surfaces[0]!.triangles));
      for (const k of s.tearSprings ?? []) if (k !== 0xffffffff) expect(k >= variants[i]!.springs.start && k < variants[i]!.springs.start + variants[i]!.springs.count).toBe(true);
    });
  });

  it('layers parameters: defaults, scene, figure, variant', () => {
    const { variants } = buildFigure(testFigure({ params: { alpha: 0.9, iterations: 50 } }));
    expect(variants.map((v) => [v.params.iterations, v.params.alpha, v.params.method])).toEqual([[10, 0.9, 'avbd'], [10, 0.9, 'vbd'], [2, 0.9, 'vbd']]);
  });

  it('refuses malformed figures with a message that says what is wrong', async () => {
    const def = testFigure();
    const broken = (change: Partial<FigureDef>): Promise<unknown> => open(testFigure(change));
    await expect(broken({ build: undefined })).rejects.toThrow(/builds a scene/);
    await expect(broken({ variants: [{ ...def.variants[0]!, color: 'red' }] })).rejects.toThrow(/#rrggbb/);
    await expect(broken({ variants: [def.variants[0]!, { ...def.variants[1]!, params: { dt: 1 / 30 } }] })).rejects.toThrow(/same dt/);
    await expect(broken({ quote: { metric: { kind: 'stretch', of: 'rope' }, stat: 'max', noun: 'stretch' } })).rejects.toThrow(/mark "rope"/);
  });
});

describe('in-process mode', () => {
  it('gives the poses of the bare solvers, to the last bit of a float', async () => {
    const def = testFigure(), { client } = await open(def);
    const built = buildFigure(def);
    const direct = built.variants.map((v) => new CpuWorld(v.scene, v.params));
    for (let tick = 0; tick < 40; tick++) {
      run(client, 1);
      direct.forEach((world, i) => {
        world.step();
        const { start, count } = built.variants[i]!.bodies, dx = def.variants[i]!.offset[0];
        for (let b = 0; b < count; b++) {
          const at = (start + b) * POSE_STRIDE, { x, q } = world.bodies;
          expect([...client.poses.subarray(at, at + 3)]).toEqual([Math.fround(x[3 * b]! + dx), Math.fround(x[3 * b + 1]!), Math.fround(x[3 * b + 2]!)]);
          expect([...client.poses.subarray(at + 4, at + 8)]).toEqual([...q.subarray(4 * b, 4 * b + 4)].map(Math.fround));
        }
      });
    }
  });

  it('starts over exactly, also with ticks still in the pipeline', async () => {
    const { client } = await open(testFigure());
    const start = client.poses.slice();
    run(client, 25);
    const after = client.poses.slice();
    client.reset();
    expect(client.poses).toEqual(start);
    expect(client.tick).toBe(0);
    run(client, 25);
    expect(client.poses).toEqual(after);
  });

  it('takes new parameters without disturbing the ticks already done, and keeps them after a reset', async () => {
    const { client } = await open(testFigure({ variants: [testFigure().variants[0]!] }));
    client.setParams([{ gravity: [0, 0, 0] }]);
    client.reset();
    const start = client.poses.slice();
    run(client, 10);
    for (let i = 0; i < start.length; i++) expect(client.poses[i]).toBeCloseTo(start[i]!, 5);
  });

  it('runs a scene\u2019s script on the page and applies it in the solver', async () => {
    const drive = (): { scene: SceneDesc; marks: { box: number } } => {
      const b = new SceneBuilder();
      const box = b.box([1, 1, 1], { at: [0, 5, 0], motion: 'kinematic' });
      return { scene: { ...b.build(), update: (r) => r.setBodyVelocity(box, [r.time < 0.5 ? 2 : 0, 0, 0]) }, marks: { box } };
    };
    const { client } = await open(testFigure({ build: drive, plot: { metric: { kind: 'position', of: 'box', axis: 'x' }, title: '', yLabel: '', yScale: 'linear' }, quote: undefined }));
    run(client, 60);
    for (const s of client.state) expect(s.metrics[0]).toBeCloseTo(1, 1);
  });

  it('pulls a body towards the mouse in the variants it is told to, and in no other', async () => {
    const free = (): { scene: SceneDesc; marks: { box: number } } => {
      const b = new SceneBuilder();
      return { marks: { box: b.box([0.5, 0.5, 0.5], { at: [0, 5, 0] }) }, scene: b.build() };
    };
    const { client } = await open(testFigure({ build: free, params: { gravity: [0, 0, 0] }, plot: { metric: { kind: 'position', of: 'box', axis: 'x' }, title: '', yLabel: '', yScale: 'linear' }, quote: undefined }));
    client.pull([0, 2].map((variant) => ({ variant, body: 0, local: [0, 0, 0], target: [0.4, 5, 0] })));
    let furthest = 0;
    for (let i = 0; i < 90; i++) { run(client, 1); furthest = Math.max(furthest, client.state[0]!.metrics[0]!); }
    expect(client.state.map((s) => s.metrics[0]!)).toEqual([expect.closeTo(0.4, 2), 0, expect.closeTo(0.4, 2)]);
    expect(furthest).toBeLessThan(0.41);
  });

  it('freezes a solver that blows up, says so, and lets the others go on', async () => {
    const { client, lab } = await open(testFigure({ duration: 0.5 }));
    run(client, 5);
    const kick = 1e12;
    client.setBodyVelocity(1, 2, [kick, 0, 0]);
    run(client, 6);
    expect(client.state.map((s) => s.diverged)).toEqual([false, true, false]);
    expect(client.poses.every((p) => Number.isFinite(p) && Math.abs(p) < 1e4)).toBe(true);
    expect(client.state[1]!.metrics.every(Number.isNaN)).toBe(true);
    expect(lab.summary()).toMatch(/^Peak stretch: AVBD 10 at .+ %, VBD 10 diverged, VBD 2 at .+ %$/);
    expect(client.state[1]!.time).toBeCloseTo(client.state[0]!.time, 5);
    client.reset();
    expect(client.state[1]!.diverged).toBe(false);
  });
});

describe('protocol', () => {
  const job = (index: number): VariantJob => {
    const v = buildFigure(testFigure()).variants[index]!;
    return { scene: v.scene, marks: v.marks, method: v.def.method, params: v.params, offset: v.def.offset, index };
  };
  const session = (): { send(m: ToWorker): void; replies: FromWorker[] } => {
    const replies: FromWorker[] = [], s = new LabSession((m) => replies.push(m));
    return { replies, send: (m) => s.handle(m) };
  };

  it('answers a load with ready and a step with the same buffer, filled', () => {
    const { send, replies } = session();
    send({ type: 'load', variants: [job(0), job(2)], metrics: [{ kind: 'constraint', stat: 'max' }] });
    const { words, blocks } = layoutFrame([job(0).scene, job(2).scene], 1);
    const frame = new ArrayBuffer(4 * words);
    send({ type: 'step', epoch: 7, frame, commands: [] });
    expect(replies.map((r) => r.type)).toEqual(['ready', 'frame']);
    expect(replies[1]).toMatchObject({ epoch: 7, frame });
    const f = new Float32Array(frame);
    for (const b of blocks) {
      expect(f[b.stats + STAT.time]).toBeCloseTo(1 / 60);
      expect(f[b.stats + STAT.jointCount]).toBe(LINKS + 1);
      expect(f[b.metrics]).toBe(f[b.stats + STAT.jointErrorMax]);
    }
  });

  it('turns mistakes into error messages instead of dying', () => {
    const { send, replies } = session();
    send({ type: 'load', variants: [{ ...job(0), marks: {} }], metrics: [{ kind: 'stretch', of: 'chain' }] });
    expect(replies).toEqual([{ type: 'error', message: expect.stringContaining('mark "chain"') }]);
  });

  it('shares variants out evenly', () => {
    expect(shareOut([5, 1, 4, 1, 1], 2).map((s) => s.reduce((t, i) => t + [5, 1, 4, 1, 1][i]!, 0))).toEqual([6, 6]);
    expect(shareOut([1, 1], 4)).toHaveLength(2);
  });
});

/** Stands in for Worker: keeps orders until the test lets it work through some of them. */
class SlowWorker {
  static all: SlowWorker[] = [];
  onmessage: ((e: { data: FromWorker }) => void) | null = null;
  readonly orders: ToWorker[] = [];
  terminated = false;
  private readonly session = new LabSession((m, transfer = []) => this.onmessage?.({ data: structuredClone(m, { transfer }) }));

  constructor() { SlowWorker.all.push(this); }
  postMessage(m: ToWorker, transfer: ArrayBuffer[]): void {
    const copy = structuredClone(m, { transfer });
    if (copy.type === 'load') queueMicrotask(() => this.session.handle(copy));
    else this.orders.push(copy);
  }
  terminate(): void { this.terminated = true; }
  work(steps: number): void {
    for (let done = 0; done < steps && this.orders.length > 0;) {
      const m = this.orders.shift()!;
      if (m.type === 'step') done++;
      this.session.handle(m);
    }
  }
  get pending(): number { return this.orders.filter((m) => m.type === 'step').length; }
}

describe('back-pressure', () => {
  const slowly = async (def = testFigure()): Promise<{ client: LabClient; lab: LabController; workers: SlowWorker[] }> => {
    SlowWorker.all = [];
    vi.stubGlobal('Worker', SlowWorker);
    try {
      const built = buildFigure(def), client = await LabClient.open(built, metricsOf(def), { workers: 2 });
      return { client, lab: new LabController(built, client), workers: SlowWorker.all };
    } finally {
      vi.unstubAllGlobals();
    }
  };

  it('never queues more than its three buffers, however often the display asks', async () => {
    const { client, lab, workers } = await slowly();
    expect(workers).toHaveLength(2);
    for (let i = 0; i < 500; i++) expect(lab.beat()).toBe('waiting');
    expect(workers.map((w) => w.pending)).toEqual([3, 3]);
    expect(client.tick).toBe(0);
  });

  it('moves on only when all workers have finished a tick', async () => {
    const { client, workers } = await slowly();
    workers[0]!.work(3);
    expect(client.advance()).toBe(false);
    workers[1]!.work(1);
    expect(client.advance()).toBe(true);
    expect(client.advance()).toBe(false);
    expect(client.state.map((s) => s.time)).toEqual(client.state.map(() => Math.fround(1 / 60)));
    expect(workers.map((w) => w.pending)).toEqual([1, 3]);
  });

  it('gets the same result as without delays', async () => {
    const { client, workers } = await slowly(), reference = (await open(testFigure())).client;
    for (let i = 0; client.tick < 30; i++) {
      workers[i % 2]!.work(1 + (i % 3));
      client.advance();
    }
    run(reference, 30);
    expect(client.poses).toEqual(reference.poses);
  });

  it('drops the frames of a run that was reset, and reuses their buffers', async () => {
    const { client, workers } = await slowly(), reference = (await open(testFigure())).client;
    workers[0]!.work(2);
    client.reset();
    expect(client.advance()).toBe(false);
    while (client.tick < 5) { for (const w of workers) w.work(1); client.advance(); }
    run(reference, 5);
    expect(client.poses).toEqual(reference.poses);
    for (const w of workers) w.work(99);
    for (let i = 0; i < 3; i++) expect(client.advance()).toBe(true);
    expect(workers.map((w) => w.pending)).toEqual([3, 3]);
  });

  it('wakes whoever waits for the next tick, also when the solvers are gone', async () => {
    const { client, workers } = await slowly();
    let awake = 0;
    void client.nextTick().then(() => awake++);
    await Promise.resolve();
    expect(awake).toBe(0);
    for (const w of workers) w.work(1);
    await vi.waitFor(() => expect(awake).toBe(1));
    client.advance();
    void client.nextTick().then(() => awake++);
    client.dispose();
    await vi.waitFor(() => expect(awake).toBe(2));
    expect(workers.every((w) => w.terminated)).toBe(true);
  });

  it('stops for good, with a message, when a worker fails', async () => {
    const { client, lab, workers } = await slowly();
    const heard = vi.fn();
    client.onFailure = heard;
    for (const w of workers) w.onmessage!({ data: { type: 'error', message: 'out of memory' } });
    expect(heard).toHaveBeenCalledExactlyOnceWith('out of memory');
    expect(client.failure).toBe('out of memory');
    for (const w of workers) w.work(3);
    for (let i = 0; i < 3; i++) lab.beat();
    expect(lab.beat()).toBe('waiting');
    expect(workers.map((w) => w.pending)).toEqual([0, 0]);
  });

  it('reports how fast the slowest worker can go', async () => {
    const { client } = await slowly();
    expect(client.maxSpeed).toBe(Infinity);
    // Two of the three variants share a worker, so their costs add up.
    client.state.forEach((s) => { s.ms = 20; });
    expect(client.maxSpeed).toBeCloseTo((1000 / 60) / (1.15 * 40));
  });
});

describe('the figures of the paper', () => {
  it.each(FIGURES.map((f) => [f.id, f] as const))('%s loads, runs and measures something', async (_, figure) => {
    const { client, lab } = await open(figure);
    run(client, 3);
    for (const s of client.state) {
      expect(s.diverged).toBe(false);
      expect(s.metrics.every(Number.isFinite)).toBe(true);
    }
    expect(lab.model.variants).toHaveLength(figure.variants.length);
  });
});

describe('metrics', () => {
  it('measure stretch in percent of the chain, penetration in metres', () => {
    const { scene, marks } = chainScene({ color: [1, 1, 1] });
    const world = new CpuWorld(scene, { method: 'avbd' });
    const lists = Object.fromEntries(Object.entries(marks!).map(([k, m]) => [k, typeof m === 'number' ? [m] : m]));
    const stretch = createGauge({ kind: 'stretch', of: 'chain' }, scene, lists);
    const none = { max: 0, sum: 0, count: 0 };
    expect(stretch(world, none)).toBeCloseTo(0, 6);
    // Take the ball and with it the last joint 16 cm away: 10 % of eight links of 20 cm.
    world.bodies.x[3 * (marks!.ball as number)]! += 0.16;
    expect(stretch(world, none)).toBeCloseTo(10, 6);
  });

  it('follow travel, position, drop and extension', () => {
    const b = new SceneBuilder();
    const one = b.sphere(0.5, { at: [0, 1, 0] }), two = b.sphere(0.5, { at: [3, 1, 4] });
    const spring = b.spring(one, [0, 1, 0], two, [3, 1, 4], { stiffness: 10, rest: 2 });
    const scene = b.build(), world = new CpuWorld(scene), none = { max: 0, sum: 0, count: 0 }, marks = { one: [one], both: [one, two], spring: [spring] };
    expect(createGauge({ kind: 'extension', of: 'spring' }, scene, marks)(world, none)).toBeCloseTo(3);
    world.bodies.x.set([3, 0.2, 4], 3 * one);
    expect(createGauge({ kind: 'drop', of: 'one' }, scene, marks)(world, none)).toBeCloseTo(0.8);
    expect(createGauge({ kind: 'position', of: 'both', axis: 'y' }, scene, marks)(world, none)).toBeCloseTo(0.2);
    expect(createGauge({ kind: 'travel', of: 'one' }, scene, marks)(world, none)).toBeCloseTo(5);
    expect(createGauge({ kind: 'travel', of: 'both' }, scene, marks)(world, none)).toBeCloseTo(2.5);
    expect(createGauge({ kind: 'position', of: 'one', axis: 'y' }, scene, marks)(world, none)).toBeCloseTo(0.2);
  });
});
