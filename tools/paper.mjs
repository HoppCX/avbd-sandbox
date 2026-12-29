// The application on a graphics card made of paper (fake-gpu.mjs): starts it in a headless browser that needs no WebGPU. BROWSER=webkit or firefox
// in the environment takes the engine of Safari or Firefox (`npx playwright install webkit firefox`), for everything but the pictures.
import * as playwright from 'playwright';
import { createServer } from 'vite';
import { installFakeGpu, LEAST_LIMITS } from './fake-gpu.mjs';

/**
 * Calls `run(open)`; `open(hash)` resolves to a page with the application running and the first scene up. `limits` go on top of the guaranteed ones.
 * `touch`: on a phone.
 */
export async function withPaperGpu({ width = 1280, height = 800, limits = {}, deviceScaleFactor = 1, touch = false }, run) {
  const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'silent', clearScreen: false });
  await server.listen();
  const browser = await playwright[/** @type {'chromium'} */ (process.env.BROWSER ?? 'chromium')].launch();
  try {
    return await run(async (hash) => {
      const page = Object.assign(await browser.newPage({ viewport: { width, height }, deviceScaleFactor, hasTouch: touch, isMobile: touch }), { problems: /** @type {string[]} */ ([]) });
      page.on('console', (m) => { if (m.type() === 'error') page.problems.push(m.text()); });
      page.on('pageerror', (e) => page.problems.push(e.stack ?? e.message));
      await page.addInitScript(installFakeGpu, { limits: { ...LEAST_LIMITS, ...limits } });
      await page.goto(`${server.resolvedUrls.local[0]}#${hash}`);
      await page.waitForFunction(() => window.__avbd, undefined, { timeout: 120_000 });
      await page.evaluate(() => window.__avbd.ready());
      return page;
    });
  } finally {
    await browser.close();
    await server.close();
  }
}
