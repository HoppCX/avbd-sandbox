// Collects every shader the application creates, in all variants, and holds each against the compilers of the other browsers.
//   node tools/check-wgsl.mjs [directory]      leaves the shaders and their translations there
//
// No graphics card and no WebGPU is needed: the application runs on tools/fake-gpu.mjs, which also checks every resource and layout against the
// limits that each adapter guarantees. What else is checked depends on the compilers that are there:
//   naga    that of Firefox. `cargo install naga-cli`, or NAGA=<path>. Translates to Metal, HLSL and SPIR-V.
//   wgslc   that of Safari, from Source/WebGPU/WGSL of the WebKit repository, where cmake builds it, also on Linux. WGSLC=<path>.
// Chrome's own opinion is known from running the application. Without either tool only the rules below apply. REQUIRE=naga makes its absence an error.
import { execFile } from 'node:child_process';
import { glob, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { withPaperGpu } from './paper.mjs';

const run = promisify(execFile);

/** Text that Chrome accepts and that works there by luck. Metal compiles with fast maths, which knows neither NaN nor infinity nor the sign of zero. */
const RULES = /** @type {[RegExp, string][]} */ ([
  [/!\s*\([^()&|]*(?:\([^()]*\)[^()&|]*)*[<>][^=<>]/, 'a negated comparison to catch NaN is folded away by fast maths: use sane() of math.wgsl'],
  [/\b(\w+(?:\.\w+)*)\s*!=\s*\1\b(?![.([])/, 'x != x is always false with fast maths: use sane() of math.wgsl'],
  [/\bsmoothstep\(\s*1(?:\.0*)?\s*,\s*0/, 'smoothstep with falling edges is undefined in Metal and HLSL'],
  [/\+\s*0\.0+\s*[),;]/, 'adding zero to clear the sign of zero is left out by fast maths'],
  [/\bpow\(\s*1\.0\s*-(?!\s*(?:saturate|clamp|min)\()/, 'the power of a negative number is NaN, and rounding can make this one negative: multiply, or saturate first'],
  [/\b(?:enable|requires)\s+\w/, 'optional features are not part of the baseline'],
  [/\bsubgroup\w+\(|\bquad(?:Broadcast|Swap)\w*\(/, 'subgroups are not part of the baseline'],
]);

/** smoothstep(a, b, x) with two literals in the wrong order. */
function fallingEdges(line) {
  return [...line.matchAll(/\bsmoothstep\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,/g)].some(([, a, b]) => Number(a) >= Number(b));
}

const [keep] = process.argv.slice(2);
const directory = keep ?? await mkdtemp(join(tmpdir(), 'avbd-wgsl-'));
await mkdir(directory, { recursive: true });

/** Runs a tool. Null when it was happy, otherwise what it said. */
async function complaint(command, args) {
  try {
    const { stdout, stderr } = await run(command, args, { maxBuffer: 1 << 26 });
    return { text: `${stdout}${stderr}`.trim(), failed: false };
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    return { text: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || String(e), failed: true };
  }
}

const { shaders, problems } = await withPaperGpu({}, async (open) => {
  const page = await open('');
  // Every scene, for its buffers. On some of them, with and without cloth, everything that is compiled on demand.
  await page.evaluate(async () => {
    const { actions, app, ready, advance } = window.__avbd;
    const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame); };
    const thorough = ['wall', 'curtain', 'mangle', 'pendulum', 'lab-fig4'];
    for (const { id } of app.state.catalog.value) {
      actions.loadScene(id);
      await ready();
      const all = thorough.includes(id);
      if (all) app.world?.watchImpacts?.({ picture: true, report: true });
      if (id === 'wall' || id === 'curtain') {
        // Cylinders and hulls have kernels that are compiled when the first of them comes, and more where there is cloth.
        const cube = Array.from({ length: 8 }, (_, i) => /** @type {[number, number, number]} */ ([i & 1 ? 0.1 : -0.1, i & 2 ? 0.1 : -0.1, i & 4 ? 0.1 : -0.1]));
        app.world.spawn({ shape: { type: 'cylinder', radius: 0.1, halfLength: 0.1 }, pos: [0, 9, 0] });
        app.world.spawn({ shape: { type: 'hull', points: cube }, pos: [1, 9, 0] });
      }
      await advance(2);
      if (!all) continue;
      for (const overlay of /** @type {const} */ (['overlayBvh', 'overlayContacts', 'overlayJoints'])) actions.setView(overlay, true);
      for (const lighting of /** @type {const} */ (['raster', 'traced'])) {
        for (const antialias of [true, false]) {
          actions.setView('antialias', antialias);
          actions.setView('lighting', lighting);
          await frames(4);
        }
      }
    }
    actions.loadScene('wall');
    await ready();
    actions.compare({ by: 'method' });
    while (!app.state.compare.value) await frames(1);
    await ready();
    await frames(4);
  });
  if (page.problems.length > 0) throw new Error(`The application failed:\n${page.problems.join('\n')}`);
  return page.evaluate(() => {
    const fake = /** @type {any} */ (window).__fake;
    return { shaders: [...fake.shaders.values()], problems: [...fake.problems] };
  });
});

const naga = process.env.NAGA ?? 'naga', wgslc = process.env.WGSLC ?? 'wgslc';
const versions = { naga: await complaint(naga, ['--version']), wgslc: await complaint(wgslc, ['--help']) };
if (process.env.REQUIRE === 'naga' && !versions.naga) problems.push('naga is not installed');

const jobs = shaders.map(({ label, code, uses }, i) => async () => {
  const name = `${String(i).padStart(3, '0')}-${label.replace(/[^\w.-]+/g, '_')}`, file = join(directory, `${name}.wgsl`);
  await writeFile(file, code);
  const report = (who, text) => problems.push(`${name} (${who}): ${text}`);
  code.split('\n').forEach((line, n) => {
    const text = line.replace(/\/\/.*/, '');
    for (const [pattern, why] of RULES) if (pattern.test(text)) report('rules', `line ${n + 1}: ${why}\n    ${line.trim()}`);
    if (fallingEdges(text)) report('rules', `line ${n + 1}: smoothstep with falling edges is undefined in Metal and HLSL\n    ${line.trim()}`);
  });
  if (uses.length === 0) report('collection', 'no pipeline uses this module');
  if (versions.naga) {
    const overrides = new Map(uses.map(([, , constants]) => [JSON.stringify(constants), Object.entries(constants).map(([k, v]) => `${k}=${Number(v)}`).join(',')]));
    let n = 0;
    for (const values of overrides.values()) {
      const out = join(directory, `${name}${overrides.size > 1 ? `-${n++}` : ''}`);
      // Pipelines without constants still need a value for every override without a default; there are none, so naga sees the defaults.
      const said = await complaint(naga, ['--index-bounds-check-policy', 'Restrict', '--metal-version', '2.4', '--shader-model', '60',
        ...(values ? ['--override', values] : []), file, `${out}.metal`, `${out}.hlsl`, `${out}.spv`]);
      if (said.failed) report('naga', said.text);
    }
  }
  if (versions.wgslc) {
    const said = await complaint(wgslc, ['--dump-generated-code', file]);
    if (said.failed) report('wgslc', said.text);
    else await writeFile(join(directory, `${name}.webkit.metal`), said.text);
  }
});
await Promise.all(Array.from({ length: availableParallelism() }, async () => { for (let job = jobs.pop(); job; job = jobs.pop()) await job(); }));

// A shader that never came up was not checked. The body tells entry points of the same name apart.
const plain = (code) => code.replace(/\/\/.*/g, '').replace(/\s+/g, ' ');
const created = new Map();
for (const { code, uses } of shaders) for (const [, entryPoint] of uses) created.set(entryPoint, `${created.get(entryPoint) ?? ''}${plain(code)}`);
for await (const file of glob('src/**/*.wgsl')) {
  for (const [, body, name] of plain(await readFile(file, 'utf8')).matchAll(/@(?:compute|vertex|fragment)\b.*?\b(fn (\w+)\(.{0,120})/g)) {
    if (!created.get(name)?.includes(body.replace(/\$.*/, ''))) problems.push(`${file} (collection): no pipeline uses ${name}`);
  }
}

if (!keep) await rm(directory, { recursive: true });
for (const p of problems.sort()) console.error(p);
const by = [versions.naga && `naga ${versions.naga.text}`, versions.wgslc && 'wgslc'].filter(Boolean).join(' and ') || 'the rules alone (neither naga nor wgslc is installed)';
console.log(`${shaders.length} shaders with ${shaders.reduce((n, s) => n + s.uses.length, 0)} entry points, checked by ${by}: ${problems.length === 0 ? 'all well' : `${problems.length} problems`}`);
process.exitCode = problems.length === 0 ? 0 : 1;
