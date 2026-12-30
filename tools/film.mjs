// Films a visit to the production build from the first byte on, and says when what happened.
//   npx vite build && node tools/film.mjs <directory for the frames> [hash] [seconds]
//   DIST=elsewhere SIZE=390x844 THEME=light KBPS=10000 VISITS=2 node tools/film.mjs ...      VISITS=2: the second visit finds its files in the cache
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { WEBGPU } from './browser.mjs';
import { watch } from './watch.mjs';

const [dir, hash = '', seconds = '20'] = process.argv.slice(2);
if (!dir) throw new Error('Where should the frames go?');
const [width, height] = (process.env.SIZE ?? '1280x800').split('x').map(Number);
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, build: { outDir: process.env.DIST ?? 'dist' }, logLevel: 'silent' });
const browser = await chromium.launch({ args: WEBGPU });
const context = await browser.newContext({ viewport: { width, height } });
// As if chosen on an earlier visit; without that the page is dark.
if (process.env.THEME === 'light') await context.addInitScript(() => localStorage.setItem('avbd.theme', 'day'));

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
  const { events, compiled, resources, shift, at: steps } = await page.evaluate(() => ({ .../** @type {any} */ (window).__start, resources: /** @type {PerformanceResourceTiming[]} */ (performance.getEntriesByType('resource')).map((e) => [Math.round(e.startTime), Math.round(e.responseEnd), e.name.split('/').pop(), e.transferSize]) }));
  await cdp.send('Page.stopScreencast');
  for (const [at, data] of frames) await writeFile(join(to, `${String(Math.max(0, at)).padStart(6, '0')}.jpg`), Buffer.from(data, 'base64'));
  const ends = compiled.map((c) => c[1]);
  console.log(`visit ${visit}: ${frames.length} frames in ${to}`);
  const seen = steps['first picture of the scene']?.time ?? Infinity;
  const first = resources.filter((r) => r[0] < seen);
  console.log(events.sort((a, b) => a[0] - b[0]).map(([at, what]) => `${String(at).padStart(6)} ms  ${what}`).join('\n'));
  console.log(`${compiled.length} pipelines, compiled from ${Math.min(...compiled.map((c) => c[0]))} to ${Math.max(...ends)} ms; layout shift ${shift.toFixed(3)}`);
  for (const [name, { compiled: done, solver }] of Object.entries(steps)) console.log(`${name}: ${done} pipelines, ${Math.round(100 * solver)} % of the solver`);
  console.log(`${first.length} files with ${Math.round(first.reduce((sum, r) => sum + r[3], 0) / 1000)} kB before the first picture`);
  await writeFile(join(to, 'timeline.json'), JSON.stringify({ events, compiled, resources }, null, 1));
  await page.close();
}
await browser.close();
await server.close();
