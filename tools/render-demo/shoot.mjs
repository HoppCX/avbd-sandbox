// Takes screenshots of the renderer demo with headless Chromium.
//   node tools/render-demo/shoot.mjs <output directory> <name>=<query> [<name>=<query> ...]
// Example: node tools/render-demo/shoot.mjs /tmp/shots "day=scene=studio" "night=scene=studio&theme=night"

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const [out, ...shots] = process.argv.slice(2);
if (!out || shots.length === 0) {
  console.error('usage: shoot.mjs <output directory> <name>=<query> ...');
  process.exit(1);
}
await mkdir(out, { recursive: true });
const [width, height] = (process.env.SIZE ?? '1600x1000').split('x').map(Number);
const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'error', clearScreen: false });
await server.listen();
const base = server.resolvedUrls.local[0];
// Without --use-angle=vulkan, headless Chromium on SwiftShader loses the device as soon as a WebGPU canvas is presented.
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'] });
try {
  for (const shot of shots) {
    const cut = shot.indexOf('=');
    const name = shot.slice(0, cut), query = shot.slice(cut + 1);
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[${name}] ${m.text()}`); });
    page.on('pageerror', (e) => console.log(`[${name}] ${e.message}`));
    await page.goto(`${base}tools/render-demo/index.html?still=1&${query}`);
    await page.waitForFunction(() => window.shoot || window.failed, undefined, { timeout: 120_000 });
    const t0 = Date.now();
    const url = await page.evaluate(() => (window.shoot ? window.shoot() : Promise.reject(new Error(window.failed))));
    await writeFile(join(out, `${name}.png`), Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
    console.log(`${name}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
