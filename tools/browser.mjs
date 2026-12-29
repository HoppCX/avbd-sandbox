// Starts the development server and a headless Chromium that can draw to a WebGPU canvas, with or without a graphics card.
// With BUILT=1 in the environment it serves what `npx vite build` has left in dist instead: the page as visitors get it.
// With BROWSER=firefox it takes Playwright's Firefox with its own WebGPU, which needs a Vulkan driver; Mesa's lavapipe (mesa-vulkan-drivers) will do.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox } from 'playwright';
import { createServer, preview } from 'vite';

/**
 * What headless Chromium needs to draw to a WebGPU canvas; without it the device is lost with the first frame. ANGLE has to use Vulkan as well: through
 * the driver of the computer or, on GitHub's machines (CI is set there), which have none, through the SwiftShader that comes with Chromium.
 */
export const WEBGPU = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', ...(process.env.CI ? ['--use-angle=swiftshader', '--use-vulkan=swiftshader'] : ['--use-angle=vulkan'])];

/** Firefox reads whether it may use the graphics card before Playwright can tell it, so that has to be in its profile already. */
async function launchFirefox() {
  const profile = await mkdtemp(join(tmpdir(), 'avbd-firefox-'));
  await writeFile(join(profile, 'user.js'), 'user_pref("dom.webgpu.enabled", true);\nuser_pref("gfx.webgpu.ignore-blocklist", true);\n');
  const context = await firefox.launchPersistentContext(profile, { viewport: null });
  return {
    async newPage({ viewport, reducedMotion }) {
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion });
      return page;
    },
    async close() {
      await context.close();
      await rm(profile, { recursive: true, force: true });
    },
  };
}

async function serve() {
  if (process.env.BUILT) return preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
  const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'silent', clearScreen: false });
  return server.listen();
}

/** `motion`: with the moves of the camera and the arrival of the scene, which cost dozens of frames. Otherwise as for visitors who asked for less.
 * Calls `run(open)`; `open(hash)` resolves to a page with the application running and paused. Cleans up afterwards. */
export async function withApp({ width = 1280, height = 800, renderScale = 1, motion = false }, run) {
  const server = await serve();
  const browser = process.env.BROWSER === 'firefox' ? await launchFirefox() : await chromium.launch({ args: WEBGPU });
  try {
    await run(async (hash) => {
      const page = Object.assign(await browser.newPage({ viewport: { width, height }, reducedMotion: motion ? 'no-preference' : 'reduce' }), { problems: /** @type {string[]} */ ([]) });
      page.on('console', (m) => { if (m.type() === 'error') page.problems.push(m.text()); });
      page.on('pageerror', (e) => page.problems.push(e.stack ?? e.message));
      await page.goto(`${server.resolvedUrls.local[0]}#${hash}`);
      await page.waitForFunction(() => window.__avbd, undefined, { timeout: 120_000 });
      await page.evaluate((scale) => {
        const { actions, ready, state } = window.__avbd;
        state.playing.value = false;
        state.adaptive.value = false; // the same picture on every machine
        actions.setView('renderScale', scale);
        void ready().then(() => Object.assign(window, { up: true }));
      }, renderScale);
      const outcome = await page.waitForFunction(() => {
        const status = window.__avbd.state.status.value;
        return 'up' in window ? 'up' : 'reason' in status && status.reason;
      }, undefined, { timeout: 240_000 }).then((h) => h.jsonValue(), String);
      if (outcome !== 'up') throw new Error(`#${hash} does not come up. ${outcome}\n${page.problems.join('\n')}`);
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
