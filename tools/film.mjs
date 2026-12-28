// Films a visit to the production build from the first byte on, and says when what happened.
//   npx vite build && node tools/film.mjs <directory for the frames> [hash] [seconds]
//   SIZE=390x844 THEME=dark KBPS=10000 VISITS=2 node tools/film.mjs ...      VISITS=2: the second visit finds its files in the cache
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';

const [dir, hash = '', seconds = '20'] = process.argv.slice(2);
if (!dir) throw new Error('Where should the frames go?');
const [width, height] = (process.env.SIZE ?? '1280x800').split('x').map(Number);
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'] });
const context = await browser.newContext({ viewport: { width, height }, colorScheme: process.env.THEME === 'dark' ? 'dark' : 'light' });

/** Runs in the page before anything else: notes compilations, submits and long tasks. */
function watch() {
  const log = { events: [], compiled: [], submits: 0 };
  Object.assign(window, { __film: log });
  const note = (what) => log.events.push([Math.round(performance.now()), what]);
  for (const name of ['createComputePipelineAsync', 'createRenderPipelineAsync', 'createComputePipeline', 'createRenderPipeline']) {
    const original = GPUDevice.prototype[name];
    GPUDevice.prototype[name] = function (descriptor) {
      const from = Math.round(performance.now());
      const made = original.call(this, descriptor);
      const done = () => log.compiled.push([from, Math.round(performance.now()), `${name.replace(/^create|Pipeline/g, '')} ${descriptor.label ?? ''}`]);
      if (made.then) made.then(done, done); else done();
      return made;
    };
  }
  const submit = GPUQueue.prototype.submit;
  GPUQueue.prototype.submit = function (list) { if (log.submits++ === 0) note('first submit'); return submit.call(this, list); };
  const texture = GPUCanvasContext.prototype.getCurrentTexture;
  let drawn = false;
  GPUCanvasContext.prototype.getCurrentTexture = function () { if (!drawn) { drawn = true; note('first canvas frame'); } return texture.call(this); };
  new PerformanceObserver((list) => { for (const e of list.getEntries()) note(e.duration ? `${e.name} of ${Math.round(e.duration)} ms` : e.name); }).observe({ entryTypes: ['paint', 'longtask'] });
  const poll = setInterval(() => {
    const app = window.__avbd?.app;
    if (app?.world && !log.world) { log.world = true; note('the world is there'); }
    if (app?.world?.stats?.tick > 0) { note('the first measured tick'); clearInterval(poll); }
  }, 10);
}

for (let visit = 1; visit <= Number(process.env.VISITS ?? 1); visit++) {
  const page = await context.newPage();
  await page.addInitScript(watch);
  const to = join(dir, `visit-${visit}`);
  await mkdir(to, { recursive: true });
  const cdp = await context.newCDPSession(page);
  if (process.env.KBPS) await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: (Number(process.env.KBPS) * 1000) / 8, uploadThroughput: 1e6 });
  const frames = [];
  let start = 0;
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    frames.push([Math.round(metadata.timestamp * 1000 - start), data]);
    void cdp.send('Page.screencastFrameAck', { sessionId });
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80 });
  start = Date.now();
  await page.goto(`${server.resolvedUrls.local[0]}${hash && `#${hash}`}`, { waitUntil: 'commit' });
  await page.waitForTimeout(Number(seconds) * 1000);
  const { events, compiled, resources } = await page.evaluate(() => ({ .../** @type {any} */ (window).__film, resources: /** @type {PerformanceResourceTiming[]} */ (performance.getEntriesByType('resource')).map((e) => [Math.round(e.startTime), Math.round(e.responseEnd), e.name.split('/').pop(), e.transferSize]) }));
  await cdp.send('Page.stopScreencast');
  for (const [at, data] of frames) await writeFile(join(to, `${String(Math.max(0, at)).padStart(6, '0')}.jpg`), Buffer.from(data, 'base64'));
  const ends = compiled.map((c) => c[1]);
  console.log(`visit ${visit}: ${frames.length} frames in ${to}`);
  console.log(events.map(([at, what]) => `${String(at).padStart(6)} ms  ${what}`).join('\n'));
  console.log(`${compiled.length} pipelines, compiled from ${Math.min(...compiled.map((c) => c[0]))} to ${Math.max(...ends)} ms`);
  await writeFile(join(to, 'timeline.json'), JSON.stringify({ events, compiled, resources }, null, 1));
  await page.close();
}
await browser.close();
await server.close();
