// Starts the development server and a headless Chromium that can draw to a WebGPU canvas, with or without a graphics card.
// With BUILT=1 in the environment it serves what `npx vite build` has left in dist instead: the page as visitors get it.
import { chromium } from 'playwright';
import { createServer, preview } from 'vite';

async function serve() {
  if (process.env.BUILT) return preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
  const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'silent', clearScreen: false });
  return server.listen();
}

/** Calls `run(open)`; `open(hash)` resolves to a page with the application running and paused. Cleans up afterwards. */
export async function withApp({ width = 1280, height = 800, renderScale = 1 }, run) {
  const server = await serve();
  // Without --use-angle=vulkan, headless Chromium on SwiftShader loses the device as soon as a WebGPU canvas is presented.
  const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'] });
  try {
    await run(async (hash) => {
      const page = Object.assign(await browser.newPage({ viewport: { width, height } }), { problems: /** @type {string[]} */ ([]) });
      page.on('console', (m) => { if (m.type() === 'error') page.problems.push(m.text()); });
      page.on('pageerror', (e) => page.problems.push(e.stack ?? e.message));
      await page.goto(`${server.resolvedUrls.local[0]}#${hash}`);
      await page.waitForFunction(() => window.__avbd, undefined, { timeout: 120_000 });
      await page.evaluate(async (scale) => {
        const { actions, ready, state } = window.__avbd;
        state.playing.value = false;
        actions.setView('renderScale', scale);
        await ready();
      }, renderScale);
      return page;
    });
  } finally {
    await browser.close();
    await server.close();
  }
}

/** Waits until the picture on the canvas is up to date. */
export async function settled(page) {
  // What was just asked for has to reach the next frames before the answer means anything.
  await page.evaluate(async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); });
  await page.waitForFunction(() => window.__avbd.app.resting, undefined, { timeout: 120_000, polling: 100 });
}

/** Runs an ordinary scene as fast as the GPU allows, or a figure of the lab as fast as its solvers do. */
export const advance = (page, ticks) => page.evaluate(async (n) => {
  const { advance, app } = window.__avbd;
  const world = /** @type {any} */ (app.world); // only the lab's figures can run themselves
  if (world.run) await world.run(n);
  else await advance(n);
}, ticks);
