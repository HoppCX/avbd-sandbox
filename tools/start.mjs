// Opens the production build like a first visitor and fails when the order of the start gets worse, or when something that can happen
// meanwhile goes wrong. Counts and order only: milliseconds would say more about this computer than about the page.
//   node tools/start.mjs        DIST=elsewhere: a build that is there already
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { WEBGPU } from './browser.mjs';
import { watch } from './watch.mjs';

/** Pipelines that may be compiled before the first picture of the opening scene, those of the solver not counted. */
const MOST_PIPELINES = 24;
/**
 * What may be downloaded, fonts aside: for the interface and the drawing, and for the first picture. All scenes are part of the first script; the next
 * large ones should be fetched when they are opened.
 */
const MOST_KILOBYTES = { drawing: 185, picture: 305 };

const made = process.env.DIST ? null : await mkdtemp(join(tmpdir(), 'avbd-start-'));
const outDir = process.env.DIST ?? made;
if (made) await build({ build: { outDir: made }, logLevel: 'warn' });
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, build: { outDir }, logLevel: 'silent' });
const browser = await chromium.launch({ args: WEBGPU });
// Without a graphics card a single picture can hold up the compiler for seconds, hence the few pixels.
const TIMEOUT = { timeout: 300_000 };

/** The page that is being tried. */
let latest = null;

async function open(hash = '', before = [], viewport = { width: 900, height: 560 }) {
  const page = latest = Object.assign(await browser.newPage({ viewport, deviceScaleFactor: 0.5 }), { problems: /** @type {string[]} */ ([]) });
  page.on('console', (m) => { if (m.type() === 'error') page.problems.push(m.text()); });
  page.on('pageerror', (e) => page.problems.push(e.stack ?? e.message));
  for (const script of before) await page.addInitScript(script);
  await page.goto(`${server.resolvedUrls.local[0]}${hash && `#${hash}`}`, { waitUntil: 'commit' });
  return page;
}

/** Notes every height that the caption has. */
function measureCaption() {
  const heights = new Set();
  Object.assign(window, { __heights: heights });
  const look = () => {
    const caption = document.querySelector('.caption');
    if (caption) heights.add(Math.round(caption.getBoundingClientRect().height));
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/** The graphics card answers only after `window.__answer()`. */
function holdBack() {
  const request = GPU.prototype.requestAdapter;
  const asked = new Promise((resolve) => { Object.assign(window, { __answer: resolve }); });
  GPU.prototype.requestAdapter = async function (options) { await asked; return request.call(this, options); };
}
const drawn = (page) => page.waitForFunction(() => {
  const canvas = /** @type {HTMLCanvasElement | null} */ (document.querySelector('.sketch'));
  return canvas && canvas.width > 300 && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((v) => v > 0);
}, undefined, TIMEOUT);
/** Not by the measurements, which come much later. */
const runs = (page) => page.waitForFunction(() => /** @type {any} */ (window.__avbd?.app.world)?.tick > 0, undefined, TIMEOUT);
const answer = (page) => page.evaluate(() => /** @type {any} */ (window).__answer());

async function step(name, run) {
  const start = Date.now();
  const page = await run().catch(async (e) => {
    console.log(`Failed: ${name}`, latest?.problems, await latest?.evaluate(() => {
      const { app, state } = window.__avbd ?? {}, { events, compiled, asked } = /** @type {any} */ (window).__start ?? {};
      return { events, compiled: compiled?.length, asked: asked?.length, status: state?.status.value, loading: state?.loading.value, world: !!app?.world, reveal: app?.['reveal'], progress: app?.world?.progress, tick: app?.world?.['tick'] };
    }).catch(String));
    throw e;
  });
  assert.deepEqual(page.problems, [], name);
  await page.close();
  console.log(`ok  ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
}

try {
  await step('first the interface, then a drawing, then the scene, then its physics', async () => {
    const page = await open('', [watch, measureCaption]);
    await page.waitForFunction(() => /** @type {any} */ (window).__start.at['physics running'], undefined, TIMEOUT);
    const { events, at, shift, files, heights, faces } = await page.evaluate(() => ({
      .../** @type {any} */ (window).__start,
      heights: [.../** @type {any} */ (window).__heights],
      faces: [...document.fonts].map((f) => `${f.family} ${f.weight} ${f.style}`),
      files: /** @type {PerformanceResourceTiming[]} */ ([...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]).map((e) => ({ name: e.name, from: e.startTime, bytes: e.encodedBodySize })),
    }));
    const order = events.map(([, what]) => what);
    const inOrder = ['interface', 'script runs', 'drawing of the scene', 'first picture of the scene', 'physics running'];
    const places = inOrder.map((what) => order.indexOf(what));
    assert.ok(places.every((p) => p >= 0), `missing: ${inOrder.filter((_, i) => places[i] < 0)}`);
    for (let i = 1; i < places.length; i++) assert.ok(places[i - 1] < places[i], `${inOrder[i]} came before ${inOrder[i - 1]}`);
    // The head of the page asks for it, right after the first paint. From here the script comes in no time, so either may be first.
    assert.ok(order.indexOf('graphics card asked for') < places[2], `the graphics card was asked for late: ${order}`);
    const first = at['first picture of the scene'];
    const weigh = (wanted) => files.filter((f) => f.from < first.time && wanted(f.name)).reduce((sum, f) => sum + f.bytes, 0) / 1000;
    const kilobytes = { drawing: weigh((name) => /\/$|\/index-/.test(name)), picture: weigh((name) => !name.endsWith('.woff2')) };
    console.log(`    first picture after ${first.compiled} of ${first.asked} pipelines asked for, ${first.compiled - first.picture} of them the solver's, ${Math.round(100 * first.solver)} % of the solver and ${Math.round(kilobytes.picture)} kB, ${Math.round(kilobytes.drawing)} of them for the drawing; layout shift ${shift.toFixed(4)}`);
    assert.ok(first.picture <= MOST_PIPELINES, `${first.picture} pipelines for the first picture`);
    assert.ok(first.solver < 1, 'the scene has waited for its solver');
    assert.ok(kilobytes.drawing < MOST_KILOBYTES.drawing && kilobytes.picture < MOST_KILOBYTES.picture, `too much to download: ${JSON.stringify(kilobytes)} kB`);
    assert.ok(shift < 0.002, `the page moved by ${shift} while it loaded: ${order.filter((what) => /shift/.test(what))}`);
    assert.equal(heights.length, 1, `the caption changed its height while the page loaded: ${heights}`);
    // A second set of the same faces makes all text invisible until it is there.
    assert.equal(new Set(faces).size, faces.length, `fonts declared twice: ${faces}`);
    return page;
  });

  await step('a caption that is shown whole stays whole when the scene comes', async () => {
    const page = await open('', [measureCaption], { width: 1280, height: 720 });
    await page.waitForFunction(() => /** @type {any} */ (window.__avbd?.app)?.world && window.__avbd.app['reveal'] > 0, undefined, TIMEOUT);
    const heights = await page.evaluate(() => [.../** @type {any} */ (window).__heights]);
    assert.ok(heights.length === 1 && heights[0] > 100, `the caption changed its height while the page loaded: ${heights}`);
    return page;
  });

  await step('a ball thrown at the drawing, a slider, another scene and a new window size before the graphics card answers', async () => {
    const page = await open('scene=cards&o.levels=4', [holdBack]);
    await drawn(page);
    await page.setViewportSize({ width: 800, height: 600 });
    await page.evaluate(() => window.__avbd.actions.loadScene('tensegrity'));
    await drawn(page);
    assert.equal(await page.evaluate(() => document.querySelector('.sketch').clientWidth), 800);
    await page.evaluate(() => window.__avbd.actions.setParam('iterations', 7));
    await page.keyboard.press('t');
    // Where neither the caption nor the options of the tool are in the way.
    assert.equal(await page.evaluate(() => document.elementFromPoint(560, 130).id), 'view');
    await page.mouse.click(560, 130);
    await answer(page);
    await runs(page);
    const { scene, thrown, sketches } = await page.evaluate(() => ({ scene: window.__avbd.state.scene.value.id, thrown: window.__avbd.app.world.bodyCount - window.__avbd.app.world.scene.bodies.filter((b) => b.motion === 'dynamic').length, sketches: document.querySelectorAll('.sketch:not(.is-done)').length }));
    assert.equal(await page.evaluate(() => window.__avbd.app.world.params.iterations), 7, 'the slider was moved in vain');
    assert.deepEqual({ scene, thrown, sketches }, { scene: 'tensegrity', thrown: 1, sketches: 0 });
    return page;
  });

  await step('another scene while the solver is being compiled, and back again', async () => {
    const page = await open('scene=cards');
    await page.waitForFunction(() => window.__avbd?.app.world, undefined, TIMEOUT);
    await page.evaluate(() => window.__avbd.actions.loadScene('arch'));
    await page.waitForFunction(() => window.__avbd.state.scene.value.id === 'arch', undefined, TIMEOUT);
    await runs(page);
    await page.waitForFunction(() => location.hash === '#scene=arch', undefined, TIMEOUT);
    await page.goBack({ waitUntil: 'commit' });
    await page.waitForFunction(() => window.__avbd.state.scene.value.id === 'cards', undefined, TIMEOUT);
    return page;
  });

  await step('the device is lost while the solver is being compiled', async () => {
    const page = await open('scene=arch');
    await page.waitForFunction(() => window.__avbd?.app.world, undefined, TIMEOUT);
    await page.evaluate(() => window.__avbd.app['recover']('simulated'));
    await runs(page);
    assert.match(page.problems.shift() ?? '', /device lost: simulated/);
    assert.equal(await page.evaluate(() => window.__avbd.state.scene.value.id), 'arch');
    return page;
  });

  await step('a browser without WebGPU gets a page worth seeing', async () => {
    const page = await open('', [() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined })]);
    await page.waitForSelector('.on-paper', TIMEOUT);
    const ink = () => page.evaluate(() => /** @type {HTMLCanvasElement} */ (document.querySelector('.on-paper')).toDataURL());
    const before = await ink();
    await page.waitForFunction((old) => /** @type {HTMLCanvasElement} */ (document.querySelector('.on-paper')).toDataURL() !== old, before, { ...TIMEOUT, polling: 500 });
    assert.match(await page.textContent('.notice-page'), /Chrome or Edge/);
    await page.locator('.gallery li').last().scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('.gallery li:last-child img.is-loaded'), undefined, TIMEOUT);
    return page;
  });
} finally {
  await browser.close();
  await server.close();
  if (made) await rm(made, { recursive: true });
}
