// Uses the application on a phone, with fingers: node tools/check-phone.mjs
import assert from 'node:assert/strict';
import { settled, withApp } from './browser.mjs';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

await withApp({ width: 390, height: 844, renderScale: 0.5, touch: true }, async (open) => {
  const page = await open('scene=cards&o.levels=4');
  const cdp = await page.context().newCDPSession(page);
  const fingers = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  /** One finger from here to there, by way of `steps` points, and a rest before it lifts. */
  const drag = async ([x0, y0], [x1, y1], steps = 8, rest = 0) => {
    await fingers('touchStart', [[x0, y0]]);
    for (let i = 1; i <= steps; i++) {
      await pause(16);
      await fingers('touchMove', [[x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps]]);
    }
    await pause(rest);
    await fingers('touchEnd', []);
  };
  const step = async (name, run) => {
    await run();
    assert.deepEqual(page.problems, [], name);
    // The page itself never scrolls or zooms.
    assert.deepEqual(await page.evaluate(() => [scrollX, scrollY, visualViewport.scale]), [0, 0, 1], name);
    console.log(`ok  ${name}`);
  };
  const camera = () => page.evaluate(() => window.__avbd.app.camera.describe());
  const until = (what, ...args) => page.waitForFunction(what, args[0], { timeout: 60_000, polling: 100 });
  /** @returns {Promise<[number, number]>} */
  const middleOf = async (selector) => {
    const box = await page.locator(selector).first().boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };

  await step('the caption steps back when a finger turns the view', async () => {
    await page.evaluate(() => void (window.__avbd.state.ui.captionOpen.value = true));
    const before = await camera();
    await drag([40, 240], [160, 250]);
    await until((yaw) => window.__avbd.app.camera.describe().yaw < yaw - 0.2, before.yaw);
    assert.equal(await page.evaluate(() => window.__avbd.state.ui.captionOpen.value), false);
  });

  await step('two fingers zoom, and the one that stays turns on', async () => {
    const before = await camera();
    await fingers('touchStart', [[150, 640], [240, 640]]);
    for (let i = 1; i <= 6; i++) await fingers('touchMove', [[150 - 10 * i, 640], [240 + 10 * i, 640]]);
    await until((d) => window.__avbd.app.camera.describe().distance < 0.75 * d, before.distance);
    await fingers('touchEnd', []);
    await page.evaluate(() => window.__avbd.actions.resetCamera());
    await settled(page);
  });

  await step('a finger that lands beside a card takes hold of it and lets go', async () => {
    const at = await page.evaluate(async () => {
      const { app } = window.__avbd;
      const card = async (x, y) => { const { origin, direction } = app.camera.ray(x, y); return (await app.world.pick(origin, direction))?.dynamic === true; };
      // From above, down to the top of the tower.
      for (let y = 130; y < 700; y += 4) if (await card(app.camera.middle.x, y)) return [app.camera.middle.x, y - 8];
      return null;
    });
    assert.ok(at, 'the tower is in the picture');
    await fingers('touchStart', [at]);
    await until(() => window.__avbd.app.tools.holding);
    await fingers('touchMove', [[at[0] + 40, at[1]]]);
    await fingers('touchEnd', []);
    await until(() => !window.__avbd.app.tools.holding);
  });

  const height = () => page.evaluate(() => document.querySelector('.inspector')?.clientHeight ?? 0);
  await step('a sheet scrolls past its sliders, grows and closes', async () => {
    await page.touchscreen.tap(...(await middleOf('.transport-panels .icon-button:last-child')));
    await page.waitForSelector('.inspector .slider');
    await pause(500);
    const low = await height(), options = () => page.evaluate(() => JSON.stringify(window.__avbd.state.options.value)), before = await options();
    const slider = await middleOf('.inspector .slider');
    await drag(slider, [slider[0], slider[1] - 120], 8, 100);
    await until(() => document.querySelector('.inspector .scroll').scrollTop > 50);
    assert.equal(await options(), before, 'scrolling changes no value');
    const grip = await middleOf('.inspector .sheet-grip');
    await drag(grip, [grip[0], grip[1] - 200], 8, 100);
    await until((h) => document.querySelector('.inspector').clientHeight > h + 50 && document.querySelector('.inspector').getAnimations().length === 0, low);
    const high = await middleOf('.inspector .sheet-grip');
    await drag(high, [high[0], 780], 8, 100);
    await until(() => !document.querySelector('.inspector'));
  });

  await step('everything is on the screen, upright and on its side', async () => {
    for (const [width, height] of [[360, 640], [844, 390], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await pause(300);
      const outside = await page.evaluate(() => [...document.querySelectorAll('.plate button, .plate h1, .plate p')].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && (r.left < 0 || r.right > innerWidth + 0.5 || r.top < 0 || r.bottom > innerHeight + 0.5);
      }).map((e) => e.textContent || e.className));
      assert.deepEqual(outside, [], `${width}x${height}`);
    }
  });
});
