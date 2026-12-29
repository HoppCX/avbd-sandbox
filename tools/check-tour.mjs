// Takes the guided tour the way visitors do: from its link to its end, with a hand in it on the way: node tools/check-tour.mjs
// It runs on a card made of paper (fake-gpu.mjs), where nothing falls but time passes at full speed. What the stops show is for eyes to judge
// (tools/loops.mjs), and that they fit their scenes is in tests/unit/tour.test.ts.
import assert from 'node:assert/strict';
import { withPaperGpu } from './paper.mjs';

for (const [device, size] of /** @type {const} */ ([['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844, touch: true }]])) {
  await withPaperGpu(size, async (open) => {
    const page = await open('scene=cards&o.levels=4');
    const tour = () => page.evaluate(() => window.__avbd.state.tour.value);
    const until = (what, arg) => page.waitForFunction(what, arg, { timeout: 60_000, polling: 50 });
    const stop = (n) => until((k) => { const { state, app } = window.__avbd; return state.tour.value?.stop === k && app.stage.tour?.arrived; }, n);
    const step = async (name, run) => {
      await run();
      assert.deepEqual(page.problems, [], name);
      console.log(`ok  ${device}: ${name}`);
    };
    const caption = page.locator('.tour-text p'), slip = page.locator('.tour-slip');

    await step('the link starts it, and the panels make room', async () => {
      await page.evaluate(() => { location.hash = '#tour'; });
      await stop(0);
      await caption.waitFor();
      assert.equal(await page.locator('.masthead').count(), 0);
      const [box, port] = [await page.locator('.tour').boundingBox(), page.viewportSize()];
      assert.ok(box.y > 0.6 * port.height, 'the caption leaves the picture its room');
      assert.ok(await page.evaluate(() => [...document.querySelectorAll('.tour-text, .tour-controls')].every((e) => e.scrollWidth <= innerWidth && e.getBoundingClientRect().bottom <= innerHeight)), 'all of it is on the screen');
    });

    await step('a touch of the scene hands it over, and the tour waits', async () => {
      if (device === 'phone') await page.touchscreen.tap(180, 200);
      else await page.mouse.click(640, 250);
      await slip.waitFor();
      assert.equal(await page.locator('.masthead').count(), 1);
      const { text } = await tour();
      await page.waitForTimeout(500);
      assert.equal((await tour()).text, text);
      await slip.getByText('Go on with it').click();
      await caption.waitFor();
      assert.equal((await tour()).mode, 'playing');
    });

    await step('it pauses, and time with it', async () => {
      await page.getByRole('button', { name: 'Pause' }).click();
      assert.equal((await tour()).mode, 'paused');
      const tick = () => page.evaluate(() => window.__avbd.app.tickNow);
      // Time comes to a stop softly.
      await page.waitForTimeout(700);
      const before = await tick();
      await page.waitForTimeout(300);
      assert.equal(await tick(), before);
      await page.getByRole('button', { name: 'Go on' }).click();
    });

    await step('it goes through all its stops, and the next scene is there before its turn', async () => {
      const { count } = await tour();
      for (let i = 1; i < count; i++) {
        await until(() => window.__avbd.app.nextIsReady);
        await page.getByRole('button', { name: 'Forward' }).click();
        await stop(i);
        await caption.waitFor();
      }
      // The old picture has gone.
      await until(() => !document.querySelector('.farewell'));
    });

    if (device === 'desktop') await step('the keyboard leads it as well', async () => {
      await page.keyboard.press('ArrowLeft');
      await stop(4);
      await page.keyboard.press('Space');
      assert.equal((await tour()).mode, 'paused');
      await page.keyboard.press('Space');
      await page.keyboard.press('t');
      assert.deepEqual([(await tour()).mode, await page.evaluate(() => window.__avbd.state.tool.value)], ['aside', 'throw']);
    });

    await step('another scene does not end it', async () => {
      await page.evaluate(() => { const { actions } = window.__avbd; window.__avbd.app.stage.tour.stepAside(); actions.setTool('grab'); actions.loadScene('arch'); });
      await until(() => window.__avbd.state.scene.value?.id === 'arch');
      const { stop: at } = await tour();
      await page.evaluate(() => { window.__avbd.state.ui.toolOptionsOpen.value = false; });
      await slip.getByText('Go on with it').click();
      await stop(at);
      await until(() => window.__avbd.state.scene.value?.id !== 'arch');
    });

    await step('whoever leaves has the scene, the panels and its address', async () => {
      await page.getByRole('button', { name: 'Leave the tour' }).click();
      assert.equal(await tour(), null);
      await page.locator('.masthead').waitFor();
      await until(() => location.hash.startsWith('#scene='));
      assert.equal(await page.evaluate(() => window.__avbd.state.params.value.method), 'avbd');
    });

    await step('less motion means cuts', async () => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => { location.hash = '#tour'; });
      await stop(0);
      const views = await page.evaluate(async () => { const seen = []; for (let i = 0; i < 20; i++) { await new Promise(requestAnimationFrame); seen.push(JSON.stringify(window.__avbd.app.stage.tour.view)); } return new Set(seen).size; });
      assert.equal(views, 1);
    });
  });
}

// A visit that begins with the link.
await withPaperGpu({ width: 1280, height: 800 }, async (open) => {
  const page = await open('tour');
  await page.waitForFunction(() => window.__avbd.state.tour.value?.text && window.__avbd.app.stage.tour?.arrived, undefined, { timeout: 60_000 });
  // Time has stood still until the first caption was there.
  assert.ok(await page.evaluate(() => window.__avbd.app.tickNow) === 0);
  assert.deepEqual(page.problems, []);
  assert.equal(await page.evaluate(() => location.hash), '#tour');
  console.log('ok  the address of the tour opens it');
});
