// Takes the graphics card away from the application, in the ways that happen to visitors: node tools/check-lost.mjs
// It runs on a card made of paper (fake-gpu.mjs), which can be lost at any moment.
import { withPaperGpu } from './paper.mjs';

/** @typedef {import('playwright').Page} Page */

/** @param {Page} page @param {boolean} hidden */
const hide = (page, hidden) => page.evaluate((hidden) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
/** @param {Page} page */
const lose = (page) => page.evaluate(() => /** @type {any} */ (window).__fake.device.lose('unknown', 'taken away'));
/** @param {Page} page @param {boolean} there */
const adapter = (page, there) => page.evaluate((there) => { /** @type {any} */ (window).__fake.adapter = there; }, there);
/** @param {Page} page @param {number} n */
const devices = (page, n) => page.waitForFunction((n) => /** @type {any} */ (window).__fake.devices === n, n);
/** The scene stands there again and time passes. @param {Page} page */
const runs = (page) => page.waitForFunction(() => {
  const { app, state } = window.__avbd;
  return state.status.value.kind === 'running' && !state.loading.value && (app.world?.stats.tick ?? 0) > 5;
}, undefined, { timeout: 60_000 });
/** @param {Page} page @param {RegExp} reason */
const fails = async (page, reason) => {
  await page.waitForFunction(() => window.__avbd.state.status.value.kind === 'failed', undefined, { timeout: 30_000 });
  await page.getByText(reason).waitFor({ timeout: 10_000 });
};

/** @type {[string, (page: Page) => Promise<void>][]} */
const CASES = [
  ['a device lost before the first scene is replaced', async (page) => {
    for (const after of [0, 30, 300]) {
      await page.addInitScript((after) => {
        const { gpu } = navigator, real = gpu.requestAdapter;
        gpu.requestAdapter = async (options) => {
          gpu.requestAdapter = real;
          const adapter = await real(options), { requestDevice } = /** @type {GPUAdapter} */ (adapter);
          return Object.assign(/** @type {any} */ (adapter), { requestDevice: async () => {
            const device = /** @type {any} */ (await requestDevice());
            setTimeout(() => device.lose('unknown', 'taken away'), after);
            return device;
          } });
        };
      }, after);
      await page.reload();
      await page.waitForFunction(() => window.__avbd);
      await runs(page);
    }
  }],
  ['a card that does not give what it promises is used with less', async (page) => {
    await page.addInitScript(() => {
      const { gpu } = navigator, real = gpu.requestAdapter;
      gpu.requestAdapter = async (options) => {
        const adapter = await real(options), { requestDevice } = /** @type {GPUAdapter} */ (adapter);
        return Object.assign(/** @type {any} */ (adapter), { requestDevice: async (wanted) => {
          if (wanted.requiredLimits) throw new Error('refused');
          return requestDevice(wanted);
        } });
      };
    });
    await page.reload();
    await page.waitForFunction(() => window.__avbd);
    await runs(page);
  }],
  ['a lost device is replaced', async (page) => { await runs(page); await lose(page); await devices(page, 2); await runs(page); }],
  ['a device lost twice in a row is given up', async (page) => {
    await runs(page);
    await lose(page);
    await devices(page, 2);
    await lose(page);
    await fails(page, /twice in a row/);
  }],
  ['one lost in the background waits for the visitor, however often', async (page) => {
    for (const n of [2, 3, 4]) {
      await runs(page);
      await hide(page, true);
      await lose(page);
      await page.waitForTimeout(300);
      await devices(page, n - 1);
      await hide(page, false);
      await devices(page, n);
    }
    await runs(page);
  }],
  ['a driver that takes a moment to restart is waited for', async (page) => {
    await runs(page);
    await adapter(page, false);
    await lose(page);
    await page.waitForTimeout(1000);
    await adapter(page, true);
    await runs(page);
  }],
  ['one that never comes back is reported', async (page) => { await runs(page); await adapter(page, false); await lose(page); await fails(page, /did not come back/); }],
];

await withPaperGpu({ width: 800, height: 500 }, async (open) => {
  for (const [name, run] of CASES) {
    const page = await open('scene=jenga');
    await run(page);
    await page.close();
    console.log(`ok  ${name}`);
  }
});
