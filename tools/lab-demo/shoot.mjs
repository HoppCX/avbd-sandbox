// Pictures of Lab figures with the interface around them, from headless Chromium.
//   [SIZE=1280x800] [DRAG=x,y,dx,dy] node tools/lab-demo/shoot.mjs <output directory> <name>=<seconds>[,<seconds>...]:<query> ...
// Example: node tools/lab-demo/shoot.mjs /tmp/shots "chain=0.5,2:figure=lab-test&theme=night"
// DRAG takes hold of the body at (x, y) before the first picture and pulls it by (dx, dy) pixels.

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const [out, ...shots] = process.argv.slice(2);
if (!out || shots.length === 0) {
  console.error('usage: shoot.mjs <output directory> <name>=<seconds>,...:<query> ...');
  process.exit(1);
}
await mkdir(out, { recursive: true });
const [width, height] = (process.env.SIZE ?? '1280x800').split('x').map(Number);
const drag = process.env.DRAG?.split(',').map(Number);
const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'error', clearScreen: false });
await server.listen();
const base = server.resolvedUrls.local[0];
// Without --use-angle=vulkan, headless Chromium on SwiftShader loses the device as soon as a WebGPU canvas is presented.
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'] });
try {
  for (const shot of shots) {
    const [, name, times, query] = /^([^=]+)=([^:]+):(.*)$/.exec(shot);
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[${name}] ${m.text()}`); });
    page.on('pageerror', (e) => console.log(`[${name}] ${e.message}`));
    await page.goto(`${base}tools/lab-demo/index.html?still=1&${query}`);
    await page.waitForFunction(() => window.lab || window.failed, undefined, { timeout: 120_000 });
    const failed = await page.evaluate(() => window.failed);
    if (failed) throw new Error(failed);
    if (drag) console.log(`${name}: holding body ${await page.evaluate((d) => window.lab.drag(...d), drag)}`);
    for (const time of times.split(',').map(Number)) {
      await page.evaluate((t) => window.lab.runTo(t), time);
      // Screenshots of a WebGPU canvas come out empty between frames, so a picture of it takes its place.
      await page.evaluate(async () => {
        let img = document.querySelector('#still');
        if (!img) {
          img = document.createElement('img');
          img.id = 'still';
          img.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh';
          document.querySelector('#view').after(img);
        }
        img.src = await window.lab.picture();
        await img.decode();
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      const file = join(out, `${name}-${time}.png`);
      await page.screenshot({ path: file });
      console.log(`${file}\n  ${await page.evaluate(() => `${window.lab.world.lab.summary()}; ${window.lab.world.costs.map((ms) => ms.toFixed(2)).join(' / ')} ms per tick`)}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
