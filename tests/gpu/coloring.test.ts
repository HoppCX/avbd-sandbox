import { afterAll, afterEach, expect, test } from 'vitest';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { CNT, IA, JACOBI_COLOR, NONE, PARAMS } from '../../src/gpu/layout.ts';
import { deviceErrors } from './helpers.ts';
import { body, fixed, joint, particle, Rig, spring, type ManifoldInput, type RigScene } from './solverRig.ts';

const rigs: Rig[] = [];
afterEach(() => expect(deviceErrors).toEqual([]));
afterAll(() => rigs.forEach((r) => r.destroy()));

/** Deterministic pseudo-random integers. */
function random(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 2 ** 32) * n); };
}
type Edge = readonly [number, number];
const link = ([a, b]: Edge): ManifoldInput => ({ bodyA: a, bodyB: b, n: [0, 1, 0], friction: [0, 0], contacts: [{ rA: [0, 0, 0], rB: [0, 0, 0], c0: [-1, 0, 0] }] });

async function make(scene: RigScene): Promise<Rig> {
  const rig = await Rig.create({ ...scene, params: { gravity: [0, 0, 0], ...scene.params } });
  rigs.push(rig);
  return rig;
}

interface Coloring { color: Uint32Array; colors: number; jacobi: number }

function encodeColoring(rig: Rig): void {
  const enc = rig.device.createCommandEncoder();
  const pass = enc.beginComputePass();
  rig.solver.encodeAdjacency(pass, 0);
  rig.solver.encodeColoring(pass);
  pass.end();
  rig.device.queue.submit([enc.finish()]);
}

/** Runs one colouring, checks every promise the solver relies on, and returns it. */
async function colored(rig: Rig, edges: readonly Edge[]): Promise<Coloring> {
  encodeColoring(rig);
  const { buffers: b, device } = rig;
  const n = b.scene.bodies.length;
  const [all, order, counters, indirect] = (await Promise.all([b.colors, b.order, b.counters, b.indirect].map((x) => readBuffer(device, x)))).map((x) => new Uint32Array(x)) as [Uint32Array, Uint32Array, Uint32Array, Uint32Array];
  const color = all.slice(all.length / 2, all.length / 2 + n);
  const limit = b.paramWords.u[PARAMS.colorLimit]!;
  let clashes = 0;
  for (const [i, j] of edges) if (color[i] === color[j] && color[i]! < JACOBI_COLOR) clashes++;
  expect(clashes).toBe(0);

  let at = 0;
  const seen = new Set<number>();
  for (let c = 0; c < 32; c++) {
    expect(order[c]).toBe(at);
    const members = order.subarray(64 + order[c]!, 64 + order[32 + c]!);
    for (const i of members) { expect(color[i]).toBe(c); seen.add(i); }
    expect([...indirect.subarray((IA.COLOR0 + c) * 4, (IA.COLOR0 + c) * 4 + 4)]).toEqual([Math.ceil(members.length / 64), 1, 1, members.length]);
    if (c >= limit && c < JACOBI_COLOR) expect(members.length).toBe(0);
    at += members.length;
  }
  b.scene.bodies.forEach((desc, i) => {
    if (desc.motion === 'dynamic') { expect(seen.has(i)).toBe(true); expect(color[i]).toBeLessThan(32); } else expect(color[i]).toBe(NONE);
  });
  expect(at).toBe(seen.size);
  expect(counters[CNT.JACOBI]).toBe(order[32 + JACOBI_COLOR]! - order[JACOBI_COLOR]!);
  return { color, colors: counters[CNT.COLORS]!, jacobi: counters[CNT.JACOBI]! };
}

test('contact lists hold every manifold of every dynamic body once', async () => {
  const pick = random(5), n = 700;
  const bodies = Array.from({ length: n }, (_, i) => (i % 9 === 0 ? fixed() : body()));
  const edges: Edge[] = [];
  while (edges.length < 1500) { const a = pick(n), b = pick(n); if (a !== b) edges.push([a, b]); }
  const rig = await make({ bodies });
  for (const count of [1500, 40, 0]) { // shrinking must not leave stale entries
    rig.setManifolds(edges.slice(0, count).map(link));
    encodeColoring(rig);
    const words = new Uint32Array(await readBuffer(rig.device, rig.buffers.adjacency));
    const u = rig.buffers.paramWords.u, offsets = u[PARAMS.adjContactOffsets]!, entries = u[PARAMS.adjContactEntries]!;
    const expected: number[][] = bodies.map(() => []);
    edges.slice(0, count).forEach(([a, b], m) => { for (const i of [a, b]) if (bodies[i]!.motion === 'dynamic') expected[i]!.push(m); });
    for (let i = 0; i < n; i++) {
      const got: number[] = [];
      for (let e = words[offsets + i]!; e < words[offsets + i + 1]!; e++) {
        const m = words[entries + 2 * e]!, [a, b] = edges[m]!;
        got.push(m);
        expect(words[entries + 2 * e + 1]).toBe(a === i ? b : a);
      }
      expect(got.sort((x, y) => x - y)).toEqual(expected[i]);
    }
  }
});

test('random graph over contacts, joints, springs and tets', async () => {
  const pick = random(11), n = 1200;
  const bodies = Array.from({ length: n }, (_, i) => (i % 23 === 0 ? fixed([i, 0, 0]) : particle([i % 11, Math.floor(i / 11) % 11, Math.floor(i / 121)])));
  const edges = (count: number): Edge[] => {
    const out: Edge[] = [];
    while (out.length < count) { const a = pick(n), b = pick(n); if (a !== b) out.push([a, b]); }
    return out;
  };
  const contacts = edges(1800), jointed = edges(500), sprung = edges(1500);
  const tets = Array.from({ length: 200 }, () => { const i = pick(n - 133); return [i, i + 1, i + 11, i + 121] as const; });
  const rig = await make({
    bodies, joints: jointed.map(([a, b]) => joint(a, b)), springs: sprung.map(([a, b]) => spring(a, b)),
    tets: tets.map((t) => ({ bodies: [...t], mu: 1, lambda: 1, damping: 0 })),
  });
  const all: Edge[] = [...contacts, ...jointed, ...sprung, ...tets.flatMap(([a, b, c, d]): Edge[] => [[a, b], [a, c], [a, d], [b, c], [b, d], [c, d]])];
  rig.setManifolds(contacts.map(link));
  const first = await colored(rig, all);
  expect(first.jacobi).toBe(0);
  expect(first.colors).toBeLessThan(14);
  // Without changes the last few bodies tidy up and then nothing may move any more.
  for (let k = 0; k < 6; k++) encodeColoring(rig);
  const settled = await colored(rig, all);
  expect(settled.colors).toBeLessThanOrEqual(first.colors);
  const again = await colored(rig, all);
  expect([...again.color]).toEqual([...settled.color]);

  // New contacts are repaired within the few rounds of a normal step; what is left over must be small.
  const more = [...contacts, ...edges(60)];
  rig.setManifolds(more.map(link));
  const repaired = await colored(rig, [...all, ...more]);
  expect(repaired.jacobi).toBeLessThan(4);
  // Colours come down again when the contacts go away.
  rig.setManifolds([]);
  let calm = repaired;
  for (let k = 0; k < 4; k++) calm = await colored(rig, all.slice(contacts.length));
  expect(calm.jacobi).toBe(0);
  expect(calm.colors).toBeLessThanOrEqual(first.colors);
});

test('hubs with many neighbours cost no extra colours', async () => {
  const leaves = 900;
  const edges: Edge[] = [];
  for (let hub = 0; hub < 3; hub++) for (let i = 0; i < leaves; i++) edges.push([hub, 3 + ((i * 7 + hub) % leaves)]);
  edges.push([0, 1], [1, 2], [0, 2]);
  const rig = await make({ bodies: Array.from({ length: leaves + 3 }, () => body()), springs: edges.map(([a, b]) => spring(a, b)) });
  const { colors, jacobi } = await colored(rig, edges);
  expect(jacobi).toBe(0);
  expect(colors).toBe(4);
});

test('a clique that needs more colours than there are overflows into the Jacobi bucket', async () => {
  const n = 45;
  const edges: Edge[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) edges.push([i, j]);
  const rig = await make({ bodies: Array.from({ length: n }, () => body()), springs: edges.map(([a, b]) => spring(a, b)) });
  // In a clique every body waits for the one before it, the worst case for the number of rounds.
  for (let k = 0; k < 4; k++) encodeColoring(rig);
  const { colors, jacobi } = await colored(rig, edges);
  expect(colors).toBe(31);
  expect(jacobi).toBe(n - 31);
});

test('a low colour limit moves bodies to Jacobi but still reports the colours needed', async () => {
  const n = 12;
  const edges: Edge[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) edges.push([i, j]);
  const rig = await make({ bodies: Array.from({ length: n }, () => body()), springs: edges.map(([a, b]) => spring(a, b)) });
  rig.setLimit(5);
  let c = await colored(rig, edges);
  expect(c.colors).toBe(n);
  expect(c.jacobi).toBe(n - 5);
  rig.setLimit(c.colors);
  c = await colored(rig, edges);
  expect(c.jacobi).toBe(0);
});
