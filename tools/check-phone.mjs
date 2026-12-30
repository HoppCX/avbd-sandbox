// Uses the application on a phone, with fingers: node tools/check-phone.mjs
// It runs on a card made of paper (fake-gpu.mjs), where no ray hits anything. What a finger does to bodies is in tests/unit/app-touch.test.ts.
import assert from 'node:assert/strict';
import { withPaperGpu } from './paper.mjs';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

await withPaperGpu({ width: 390, height: 844, touch: true }, async (open) => {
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
    // Below the caption, whose links do what links do.
    await drag([40, 500], [160, 510]);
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
    await pause(1000);
  });

  const height = () => page.evaluate(() => document.querySelector('.inspector')?.clientHeight ?? 0);
  await step('a sheet scrolls past its sliders, grows and closes', async () => {
    await page.touchscreen.tap(...(await middleOf('.transport-panels .icon-button:last-child')));
    await page.touchscreen.tap(...(await middleOf('#tab-solver')));
    await page.waitForSelector('.inspector .slider');
    await pause(500);
    assert.equal(await page.evaluate(() => document.querySelector('.masthead').clientWidth), 390, 'the title keeps its room above a sheet');
    const low = await height(), options = () => page.evaluate(() => JSON.stringify([window.__avbd.state.options.value, window.__avbd.state.params.value])), before = await options();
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

  await step('both thumbs steer a machine at once, and what they let go of springs back', async () => {
    await page.evaluate(() => {
      const { state } = window.__avbd, lever = (label, low, high) => ({ label, ends: /** @type {[string, string]} */ ([low, high]) });
      state.scene.value = { ...state.scene.value, id: 'crane', controls: { left: { x: lever('Slew', 'left', 'right'), y: lever('Trolley', 'in', 'out') }, right: { y: lever('Hoist', 'down', 'up') }, action: 'Magnet' } };
      state.sceneKeys.value = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', ' '];
      state.ui.captionOpen.value = false;
    });
    const sticks = () => page.evaluate(() => window.__avbd.state.sticks.value);
    for (const [width, height] of [[390, 844], [844, 390], [360, 640], [768, 1024], [1024, 768], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await pause(400);
      const wrong = await page.evaluate(() => {
        const mine = [...document.querySelectorAll('.drive-pad, .drive-action, .drive .lever-names')], others = [...document.querySelectorAll('.transport, .instruments, .caption, .corner-view > *, .masthead-bar')];
        const box = (e) => e.getBoundingClientRect(), meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        return mine.flatMap((e, i) => {
          const r = box(e), out = r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight, small = !e.matches('.lever-names') && Math.min(r.width, r.height) < 44;
          return [...(out || small ? [e.className] : []), ...[...mine.slice(i + 1), ...others].filter((o) => meet(r, box(o))).map((o) => `${e.className} on ${o.className}`)];
        });
      });
      assert.deepEqual(wrong, [], `${width}x${height}`);
      const [left, right, button] = [await middleOf('.is-left .drive-pad'), await middleOf('.is-right .drive-pad'), await middleOf('.drive-action')];
      await fingers('touchStart', [left]);
      await fingers('touchStart', [left, right]);
      await fingers('touchMove', [[left[0] + 90, left[1]], [right[0], right[1] - 90]]);
      await until(() => window.__avbd.state.sticks.value.ry > 0.99);
      assert.deepEqual(await sticks(), { x: 1, y: 0, rx: 0, ry: 1, action: false });
      await fingers('touchEnd', []);
      await until(() => window.__avbd.state.sticks.value.x === 0 && window.__avbd.state.sticks.value.ry === 0);
      await fingers('touchStart', [button]);
      await until(() => window.__avbd.state.sticks.value.action);
      await fingers('touchEnd', []);
      await until(() => !window.__avbd.state.sticks.value.action);
    }
  });

  await step('opened on its side and turned upright, the scene is as large as if it had opened upright', async () => {
    const view = async (width, height, reload) => {
      await page.setViewportSize({ width, height });
      if (reload) {
        await page.reload();
        await until(() => window.__avbd?.app.world && !window.__avbd.state.loading.value);
      }
      await pause(1500);
      await page.evaluate(() => window.__avbd.actions.resetCamera());
      await pause(1500);
      return page.evaluate(() => { const { camera } = window.__avbd.app; return [camera.pixelsPerMetre(), ...camera.describe().target]; });
    };
    const opened = await view(390, 844, true);
    await view(844, 390, true);
    const turned = await view(390, 844, false);
    opened.forEach((v, i) => assert.ok(Math.abs(v - turned[i]) < 0.02 * Math.max(1, Math.abs(v)), `${opened} became ${turned}`));
  });

  await step('everything is on the screen, upright and on its side', async () => {
    for (const [width, height] of [[320, 568], [360, 640], [430, 932], [640, 360], [667, 375], [844, 390], [932, 430], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await pause(300);
      const outside = await page.evaluate(() => [...document.querySelectorAll('.plate button, .plate h1, .plate p')].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && (r.left < 0 || r.right > innerWidth + 0.5 || r.top < 0 || r.bottom > innerHeight + 0.5);
      }).map((e) => e.textContent || e.className));
      assert.deepEqual(outside, [], `${width}x${height}`);
      assert.ok(await page.evaluate(() => { const e = document.querySelector('.running-head'); return !e || e.scrollWidth <= e.clientWidth; }), `the numbers next to the name are cut off at ${width}x${height}`);
    }
  });
});

// Tablets and windows of every width, down to where the layout of a phone begins: the panels make room for each other.
for (const touch of [true, false]) {
  await withPaperGpu({ width: 1280, height: 800, touch }, async (open) => {
    const page = await open('scene=cards&o.levels=4');
    for (const turned of [false, true]) {
      // There is one more button once the view has been turned.
      if (turned) await page.evaluate(() => window.__avbd.app.camera.orbit(300, 50));
      for (let width = 740; width <= 1520; width += 26) {
        await page.setViewportSize({ width, height: 800 });
        await pause(60);
        const overlaps = await page.evaluate(() => {
          const boxes = ['.transport', '.instruments', '.corner-view', '.masthead', '.toolbar']
            .flatMap((name) => [...document.querySelectorAll(name)].map((e) => ({ name, box: e.getBoundingClientRect() }))).filter(({ box }) => box.width > 0);
          const apart = (a, b) => a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
          return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.name !== b.name && !apart(a.box, b.box)).map((b) => `${a.name} and ${b.name}`));
        });
        assert.deepEqual(overlaps, [], `${width} px wide, with ${touch ? 'fingers' : 'a mouse'}`);
      }
    }
    assert.deepEqual(page.problems, []);
    console.log(`ok  no panel lies on another one, with ${touch ? 'fingers' : 'a mouse'}`);
  });
}
