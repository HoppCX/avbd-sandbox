// Counts what a tick and a frame ask of the GPU: node tools/bench-count.mjs 'scene=wall@60' 'scene=pile&o.count=6000@20' ...
// The number after @ is how many ticks run first. Counts are the same on every machine, so they can be compared where there is no graphics card.
import { withApp } from './browser.mjs';

const TICKS = 4;

/** Runs in the page: wraps the encoders and reports per tick and per frame. */
async function count({ warm, ticks, detail }) {
  const { app, advance, state } = window.__avbd;
  await advance(warm);
  app.loop.stop();
  const now = /** @type {any} */ ({});
  const labels = new WeakMap();
  const direct = new Map(), indirect = new Map();
  const reset = () => { Object.assign(now, { passes: 0, direct: 0, indirect: 0, groups: 0, draws: 0, submits: 0, written: 0, copied: 0, bindGroups: 0, buffers: 0 }); direct.clear(); indirect.clear(); };
  const wrap = (proto, name, before) => {
    const original = proto[name];
    proto[name] = function (...args) { before.call(this, args); return original.apply(this, args); };
    return () => { proto[name] = original; };
  };
  const add = (map, label, n) => { const e = map.get(label) ?? [0, 0]; e[0]++; e[1] += n; map.set(label, e); };
  const undo = [
    wrap(GPUCommandEncoder.prototype, 'beginComputePass', () => { now.passes++; }),
    wrap(GPUCommandEncoder.prototype, 'beginRenderPass', () => { now.passes++; }),
    wrap(GPUCommandEncoder.prototype, 'copyBufferToBuffer', (a) => { now.copied += a.length > 3 ? a[4] : 0; }),
    wrap(GPUComputePassEncoder.prototype, 'setPipeline', function ([p]) { labels.set(this, p.label); }),
    wrap(GPUComputePassEncoder.prototype, 'dispatchWorkgroups', function ([x, y = 1]) { now.direct++; now.groups += x * y; add(direct, labels.get(this), x * y); }),
    wrap(GPUComputePassEncoder.prototype, 'dispatchWorkgroupsIndirect', function () { now.indirect++; add(indirect, labels.get(this), 0); }),
    wrap(GPURenderPassEncoder.prototype, 'draw', () => { now.draws++; }),
    wrap(GPURenderPassEncoder.prototype, 'drawIndexedIndirect', () => { now.draws++; }),
    wrap(GPUQueue.prototype, 'submit', () => { now.submits++; }),
    wrap(GPUQueue.prototype, 'writeBuffer', (a) => { now.written += a[4] ?? a[2].byteLength; }),
    wrap(GPUDevice.prototype, 'createBindGroup', () => { now.bindGroups++; }),
    wrap(GPUDevice.prototype, 'createBuffer', () => { now.buffers++; }),
  ];
  reset();
  const t0 = performance.now();
  for (let i = 0; i < ticks; i++) app.tick();
  const encode = (performance.now() - t0) / ticks;
  const tick = Object.fromEntries(Object.entries(now).map(([k, v]) => [k, v / ticks]));
  const kernels = detail ? [...direct].map(([k, [n, g]]) => [k, n / ticks, g / ticks]).concat([...indirect].map(([k, [n]]) => [`${k} (indirect)`, n / ticks, -1])) : [];
  reset();
  const view = state.view.value;
  state.view.value = { ...view, exposure: view.exposure + 1e-4 };
  await new Promise((done) => { app.loop.start(); requestAnimationFrame(() => requestAnimationFrame(() => { app.loop.stop(); done(undefined); })); });
  const frame = { ...now };
  undo.forEach((f) => f());
  await app.idle();
  return { tick, frame, encode, kernels, stats: app.world.stats };
}

const args = process.argv.slice(2), detail = args.includes('--kernels');
const shots = args.filter((a) => !a.startsWith('--'));
await withApp({ width: 320, height: 200, renderScale: 0.5 }, async (open) => {
  for (const shot of shots.length > 0 ? shots : ['scene=wall@30']) {
    const [hash, warm = '20'] = shot.split('@');
    const page = await open(hash);
    const r = await page.evaluate(count, { warm: Number(warm), ticks: TICKS, detail });
    const { stats: s } = r;
    console.log(`\n${hash}: ${s.bodies} bodies, ${s.manifolds} manifolds, ${s.colors} colours, ${s.jacobiBodies} Jacobi bodies`);
    console.table({ 'per tick': r.tick, 'in two frames': r.frame });
    for (const [label, n, groups] of r.kernels.sort((a, b) => b[1] - a[1])) console.log(`  ${String(label).padEnd(34)} ${String(n).padStart(7)} dispatches ${groups < 0 ? '' : `${String(groups).padStart(9)} groups`}`);
    if (page.problems.length > 0) console.log(page.problems);
    await page.close();
  }
});
