// Uses the application the way a person would, in a real browser, and fails on the first thing that goes wrong.
//   node tools/e2e.mjs                    the walk-through
//   node tools/e2e.mjs <dir> <hash>@<ticks>[,<ticks>...] ...    pictures of any scene, e.g. "scene=cards&o.levels=5@0,120"
import assert from 'node:assert/strict';
import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { advance, settled, withApp } from './browser.mjs';

const [dir, ...pictures] = process.argv.slice(2);
const [width, height] = (process.env.SIZE ?? '1200x750').split('x').map(Number);
const renderScale = Number(process.env.SCALE ?? 0.6);

const stats = (page) => page.evaluate(() => ({ ...window.__avbd.app.world.stats, live: window.__avbd.app.world.bodyCount }));

async function photograph(open) {
  await mkdir(dir, { recursive: true });
  for (const picture of pictures) {
    const [hash, ticks = '0'] = picture.split('@');
    const page = await open(hash);
    const name = hash.replace(/^scene=/, '').replace(/[^\w.-]+/g, '-');
    let done = 0;
    for (const tick of ticks.split(',').map(Number)) {
      await advance(page, tick - done);
      done = tick;
      await settled(page);
      await page.screenshot({ path: join(dir, `${name}-${tick}.png`) });
      console.log(name, tick, JSON.stringify(await stats(page)));
    }
    for (const p of page.problems) console.log(`  ${p}`);
    await page.close();
  }
}

/** The canvas position under which the ray of the first pick hits a dynamic body. */
const findBody = (page) => page.evaluate(async () => {
  const { app } = window.__avbd;
  const { clientWidth: w, clientHeight: h } = document.querySelector('#view');
  for (let i = 0; i < 400; i++) {
    // Outwards from the middle of the part that no panel covers.
    const r = 0.012 * i, x = w * 0.36 + Math.cos(i * 2.4) * r * w * 0.1, y = h * 0.5 + Math.sin(i * 2.4) * r * h * 0.1;
    const { origin, direction } = app.camera.ray(x, y);
    const hit = await app.world.pick(origin, direction);
    if (hit?.dynamic) return { x, y, body: hit.body };
  }
  return null;
});

async function walkThrough(open) {
  const step = async (name, run) => {
    const start = Date.now();
    await run();
    assert.deepEqual(page.problems, [], name);
    assert.deepEqual(await page.evaluate(() => window.__avbd.errors), [], name);
    console.log(`ok  ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
  };
  const page = await open('scene=cards&o.levels=4&p.iterations=8');
  const press = (key) => page.keyboard.press(key);
  const world = (read) => page.evaluate(read);

  await step('a link sets scene, options and parameters', async () => {
    assert.equal(await world(() => window.__avbd.state.scene.value.id), 'cards');
    assert.equal(await world(() => window.__avbd.app.world.params.iterations), 8);
    assert.equal((await stats(page)).live, 26);
    assert.match(await page.title(), /AVBD Sandbox/);
  });
  await step('time runs, pauses and steps', async () => {
    const tick = () => world(() => /** @type {any} */ (window.__avbd.app.world).tick);
    // The past is kept once the kernels for it are compiled, in the background and well after the scene is up. A later step looks back to tick 0.
    await page.waitForFunction(() => window.__avbd.app.world['recording'], undefined, { timeout: 120_000 });
    await press('k');
    await page.waitForFunction(() => window.__avbd.state.stats.value.tick > 4, undefined, { timeout: 120_000 });
    await press('k');
    await page.waitForFunction(() => window.__avbd.app.clock.pace === 0, undefined, { timeout: 60_000 });
    const before = await tick();
    await press('.');
    assert.equal(await tick(), before + 1);
    await settled(page);
    assert.equal(await tick(), before + 1);
    // A step out of full speed is one step as well, not a coming to rest.
    await page.evaluate(() => { window.__avbd.state.playing.value = true; });
    await page.waitForFunction((t) => /** @type {any} */ (window.__avbd.app.world).tick > t + 3, before, { timeout: 120_000 });
    const from = await page.evaluate(() => {
      const world = /** @type {any} */ (window.__avbd.app.world), { tick: at } = world;
      window.__avbd.actions.step();
      return at;
    });
    await settled(page);
    assert.equal(await tick(), from + 1);
  });
  await step('grab pulls a body', async () => {
    const at = await findBody(page);
    assert.ok(at, 'no body in view');
    const height = () => page.evaluate(async (b) => (await window.__avbd.app.world.readState()).poses[8 * b + 1], at.body);
    const before = await height();
    // Time has to run: while it stands still, a drag puts the piece somewhere else instead of pulling on it.
    await press('k');
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.waitForFunction(() => window.__avbd.app.tools.holding, undefined, { timeout: 60_000 });
    await press('k');
    await page.waitForFunction(() => window.__avbd.app.clock.pace === 0, undefined, { timeout: 60_000 });
    await page.mouse.move(at.x, at.y - 160, { steps: 4 });
    await advance(page, 60);
    assert.ok((await height()) > before + 0.2, 'the body did not follow the mouse');
    await page.mouse.up();
    await settled(page);
  });
  await step('time runs backwards and goes on from there', async () => {
    const past = () => world(() => { const { first, last, at } = window.__avbd.app.world.past; return { first, last, at }; });
    const before = await past();
    assert.equal(before.first, 0);
    assert.ok(before.last > 60, `only ${before.last} ticks are remembered`);
    await page.evaluate(() => window.__avbd.actions.scrub(0.5));
    await page.waitForFunction((t) => window.__avbd.app.world.past.at === t, before.last - 30, { timeout: 60_000 });
    await page.evaluate(() => window.__avbd.actions.scrub(null));
    await settled(page);
    assert.equal((await past()).last, before.last, 'a paused world forgot what is ahead');
    await page.mouse.move(width * 0.88, height * 0.3);
    await page.mouse.down();
    await page.waitForFunction(() => window.__avbd.app.input['gesture'] === 'orbit', undefined, { timeout: 60_000 });
    await page.mouse.move(width * 0.9, height * 0.3, { steps: 3 });
    await page.mouse.up();
    await page.evaluate(() => {
      const recorder = window.MediaRecorder;
      Reflect.deleteProperty(window, 'MediaRecorder');
      window.__avbd.actions.saveReplay();
      Object.assign(window, { MediaRecorder: recorder });
    });
    assert.equal((await past()).last, before.last, 'looking around, or a film that could not be made, cost the time ahead');
    await press('c');
    await settled(page);
    await page.evaluate(() => { window.__avbd.actions.scrub(0.5); });
    await page.waitForFunction((t) => window.__avbd.app.world.past.at === t, before.last - 30, { timeout: 60_000 });
    await page.evaluate(() => window.__avbd.actions.scrub(null));
    await press('.');
    assert.deepEqual(await past(), { first: before.first, last: before.last - 28, at: null });
  });
  await step('spawn, throw, link and remove', async () => {
    const { live } = await stats(page);
    await press('5');
    await page.mouse.click(width * 0.3, height * 0.72);
    await page.waitForFunction((n) => window.__avbd.app.world.bodyCount > n, live, { timeout: 60_000 });
    await page.keyboard.press('Control+z');
    await page.waitForFunction((n) => window.__avbd.app.world.bodyCount === n, live, { timeout: 60_000 });
    await page.mouse.click(width * 0.3, height * 0.72);
    await page.waitForFunction((n) => window.__avbd.app.world.bodyCount > n, live, { timeout: 60_000 });
    await press('t');
    await page.mouse.click(width * 0.36, height * 0.4);
    await page.waitForFunction((n) => window.__avbd.app.world.bodyCount > n + 1, live, { timeout: 60_000 });
    await advance(page, 60);
    const full = (await stats(page)).live;
    const at = await findBody(page);
    await press('l');
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.waitForFunction(() => window.__avbd.app.tools.lines.length > 0, undefined, { timeout: 60_000 });
    await page.mouse.move(at.x + 40, 60, { steps: 3 });
    await page.mouse.up();
    await page.waitForFunction(() => window.__avbd.app.world.render.joints.count === 1, undefined, { timeout: 60_000 });
    await press('Delete');
    await page.mouse.click(at.x, at.y);
    await page.waitForFunction((n) => window.__avbd.app.world.bodyCount < n, full, { timeout: 60_000 });
    await advance(page, 10);
  });
  await step('the camera turns, zooms and returns', async () => {
    const eye = () => world(() => window.__avbd.app.camera.state().eye);
    await press('g');
    await settled(page);
    const before = await eye();
    await page.mouse.move(width * 0.4, height * 0.5);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(width * 0.5, height * 0.45, { steps: 5 });
    await page.mouse.up({ button: 'right' });
    await page.mouse.wheel(0, 400);
    await settled(page);
    const turned = await eye();
    assert.ok(Math.hypot(...before.map((v, i) => v - turned[i])) > 0.5);
    await press('c');
    await settled(page);
    const home = await eye();
    assert.ok(Math.hypot(...before.map((v, i) => v - home[i])) < 0.01);
  });
  await step('one looks along an axis, and scenes are switched beside the open list', async () => {
    const eye = () => world(() => { const { eye, target } = window.__avbd.app.camera.state(); return eye.map((v, i) => v - target[i]); });
    await page.locator('.axis.is-y').click();
    await settled(page);
    const [x, y, z] = await eye();
    assert.ok(y > 10 * Math.hypot(x, z), 'the view is not from above');
    await press('c');
    await settled(page);
    await page.getByRole('button', { name: 'Scenes', exact: true }).click();
    await page.getByRole('searchbox').fill('arch');
    await press('Enter');
    await page.waitForFunction(() => window.__avbd.state.scene.value.id === 'arch', undefined, { timeout: 120_000 });
    assert.ok(await page.locator('.browser').isVisible(), 'the list has closed');
    await page.getByRole('searchbox').fill('');
    await page.locator('.card', { hasText: 'Card tower' }).click();
    await page.waitForFunction(() => window.__avbd.state.scene.value.id === 'cards', undefined, { timeout: 120_000 });
    await page.evaluate(() => window.__avbd.ready());
    await page.getByRole('searchbox').press('Escape');
    await page.waitForSelector('.browser', { state: 'detached' });
    await page.evaluate(async () => { window.__avbd.state.playing.value = false; window.__avbd.actions.setParam('iterations', 8); });
  });
  await step('an option rebuilds the scene and shows in the address', async () => {
    await page.evaluate(() => window.__avbd.actions.setOption('levels', 6));
    await page.waitForFunction(() => window.__avbd.app.world.bodyCount === 57, undefined, { timeout: 120_000 });
    await page.waitForFunction(() => location.hash.includes('o.levels=6') && location.hash.includes('p.iterations=8'));
  });
  await step('the solver can be switched and the scene reset', async () => {
    await press('v');
    assert.equal(await world(() => window.__avbd.app.world.params.method), 'vbd');
    await advance(page, 20);
    await page.evaluate(() => window.__avbd.actions.resetParams());
    assert.equal(await world(() => window.__avbd.app.world.params.method), 'avbd');
  });
  await step('a scene is solved twice, and the divider follows mouse and keys', async () => {
    const both = () => world(() => { const { first, second } = /** @type {any} */ (window.__avbd.app.world); return [first, second].map((w) => ({ method: w.params.method, tick: w.tick, bodies: w.bodyCount })); });
    const at = () => world(() => window.__avbd.state.divider.value);
    await press('y');
    await page.waitForFunction(() => window.__avbd.app.sides.on, undefined, { timeout: 120_000 });
    await page.evaluate(() => { window.__avbd.state.playing.value = false; return window.__avbd.ready(); });
    await page.waitForFunction(() => window.__avbd.app.sides.at === window.__avbd.state.divider.value, undefined, { timeout: 60_000 });
    await advance(page, 12);
    await page.evaluate(() => window.__avbd.app.world.spawn({ shape: { type: 'sphere', radius: 0.2 }, pos: [0, 4, 0] }));
    await advance(page, 12);
    const [left, right] = await both();
    assert.deepEqual([left.method, right.method], ['avbd', 'vbd']);
    assert.deepEqual([right.tick, right.bodies], [left.tick, left.bodies]);
    const knob = await page.locator('.compare-knob').boundingBox(), before = await at();
    await page.mouse.move(knob.x + 20, knob.y + 20);
    await page.mouse.down();
    await page.mouse.move(knob.x + 20 - 0.2 * width, knob.y + 10, { steps: 4 });
    await page.mouse.up();
    assert.ok(Math.abs((await at()) - before + 0.2) < 0.01, `the divider went from ${before} to ${await at()}`);
    await press('ArrowRight');
    assert.ok(Math.abs((await at()) - before + 0.18) < 0.01);
    await page.waitForFunction(() => location.hash.includes(`vs=method&at=${window.__avbd.state.divider.value.toFixed(3)}`));
    await settled(page);
    await press('y');
    assert.equal(await world(() => window.__avbd.app.sides.on), false);
    await page.waitForFunction(() => !location.hash.includes('vs='));
    // The world on the left goes on as if nothing had been.
    await advance(page, 4);
    assert.deepEqual(await world(() => { const w = /** @type {any} */ (window.__avbd.app.world); return [w.tick, w.bodyCount]; }), [left.tick + 4, left.bodies]);
  });
  await step('every view setting draws', async () => {
    for (const [key, values] of Object.entries({
      colorMode: ['solver-color', 'speed', 'load', 'error', 'material'], theme: ['night', 'day'], lighting: ['traced', 'raster'],
      overlayContacts: [true, false], overlayBvh: [true, false], overlayJoints: [true, false], antialias: [false, true], bloom: [false, true],
    })) {
      for (const value of values) {
        await page.evaluate(([k, v]) => window.__avbd.actions.setView(k, v), [key, value]);
        if (value !== 'traced') await settled(page);
        else {
          // Its running averages take minutes to settle without a graphics card. That it has started and draws is enough.
          await page.waitForFunction(() => window.__avbd.app['renderer'].settleFrames < Infinity, undefined, { timeout: 120_000 });
          await page.evaluate(async () => { for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame); });
        }
      }
    }
  });
  await step('a cloth can be cut', async () => {
    await page.evaluate(async () => { window.__avbd.actions.loadScene('curtain'); await new Promise((r) => setTimeout(r, 200)); await window.__avbd.ready(); window.__avbd.state.playing.value = false; });
    await press('x');
    await page.mouse.move(width * 0.2, height * 0.42);
    await page.mouse.down();
    await page.mouse.move(width * 0.6, height * 0.42, { steps: 6 });
    await page.mouse.up();
    await advance(page, 8);
    assert.ok((await stats(page)).brokenJoints > 10);
  });
  await step('a world is built, kept, passed on in a link and as a file', async () => {
    const scene = () => world(() => ({ title: window.__avbd.state.scene.value.title, bodies: window.__avbd.app.world.bodyCount, still: !window.__avbd.state.playing.value }));
    const load = async (act, argument) => {
      await page.evaluate(act, argument);
      await page.waitForTimeout(200);
      await page.evaluate(() => window.__avbd.ready());
    };
    const blank = () => load(() => window.__avbd.actions.loadScene('blank'));
    await blank();
    await press('5');
    await page.mouse.move(width * 0.5, height * 0.62);
    await page.mouse.down();
    await page.waitForFunction(() => window.__avbd.app.tools.lines.length > 0, undefined, { timeout: 60_000 });
    await page.mouse.move(width * 0.6, height * 0.62, { steps: 3 });
    await page.mouse.up();
    const { bodies } = await scene();
    assert.ok(bodies > 1, 'no row was set');
    await page.waitForFunction(() => location.hash.startsWith('#mine=') && window.__avbd.state.shelf.value.length === 1, undefined, { timeout: 60_000 });
    const built = { title: 'Untitled scene', bodies, still: true };
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => { window.__avbd.state.notice.value = null; window.__avbd.actions.copyWorld(); });
    await page.waitForFunction(() => window.__avbd.state.notice.value?.text.startsWith('Link copied'), undefined, { timeout: 60_000 });
    const link = await page.evaluate(() => navigator.clipboard.readText());
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), press('Control+s')]);
    assert.equal(file.suggestedFilename(), 'untitled-scene.avbd');
    await blank();
    assert.equal((await scene()).bodies, 0);
    await load((hash) => { location.hash = hash; }, new URL(link).hash);
    assert.deepEqual(await scene(), built);
    await blank();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press('Control+o')]);
    await chooser.setFiles(await file.path());
    await page.waitForFunction(() => window.__avbd.app.world.bodyCount > 0, undefined, { timeout: 60_000 });
    await page.evaluate(() => window.__avbd.ready());
    assert.deepEqual(await scene(), built);
  });
  await step('pictures and films are saved', async () => {
    const saved = async (act) => {
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), page.evaluate(act)]);
      return { name: download.suggestedFilename(), bytes: (await stat(await download.path())).size };
    };
    const picture = await saved(() => window.__avbd.actions.saveImage());
    assert.match(picture.name, /\.png$/);
    assert.ok(picture.bytes > 10_000);
    const film = await saved(async () => {
      window.__avbd.state.playing.value = true;
      window.__avbd.actions.toggleRecording();
      await new Promise((r) => setTimeout(r, 10_000)); // a slow computer needs a while to encode the first picture
      window.__avbd.actions.toggleRecording();
      window.__avbd.state.playing.value = false;
    });
    assert.match(film.name, /\.(webm|mp4)$/);
    assert.ok(film.bytes > 10_000, `a film of ${film.bytes} bytes`);
  });
  await step('a figure of the lab runs', async () => {
    await page.evaluate(async () => { window.__avbd.actions.loadScene('lab-fig7'); await new Promise((r) => setTimeout(r, 200)); await window.__avbd.ready(); });
    await page.waitForFunction(() => window.__avbd.app.world.stats.tick > 20, undefined, { timeout: 120_000 });
    assert.ok(await world(() => window.__avbd.state.labAnchors.value.length > 1));
    await press('r');
  });
  await step('a lost device is replaced', async () => {
    await page.evaluate(async () => {
      const { app } = window.__avbd;
      app.actions.loadScene('cards');
      await window.__avbd.ready();
      await app['recover']('simulated');
      await window.__avbd.ready();
    });
    assert.match(page.problems.shift(), /device lost: simulated/);
    await advance(page, 5);
    assert.equal(await world(() => window.__avbd.state.status.value.kind), 'running');
  });
  await step('a large scene opens at a size that suits the graphics card, which is not put into the link', async () => {
    await advance(page, 60); // after that a scene has proved that it runs
    const [chosen, sized, note, link] = await page.evaluate(async () => {
      const { actions, app, ready, state } = window.__avbd;
      state.adaptive.value = true;
      actions.loadScene('pile');
      await new Promise((r) => setTimeout(r, 200));
      await ready();
      state.adaptive.value = false;
      return [state.options.value.count, state.sizedOption.value, state.notice.value?.text, app['link'](false)];
    });
    assert.equal(sized, 'count');
    assert.ok(chosen >= 2000 && chosen <= 40_000, `${chosen} blocks`);
    assert.match(note ?? '', /chosen for this graphics card/);
    assert.doesNotMatch(link, /count/);
  });
  await step('the benchmark fills its table and can be copied', async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => void window.__avbd.app.bench([{ scene: 'pendulum' }]));
    await page.waitForFunction(() => window.__avbd.state.bench.value?.running === null, undefined, { timeout: 240_000 });
    const [row] = await world(() => window.__avbd.state.bench.value.rows);
    assert.ok(row.tick > 0 && row.tickIndirect > 0 && row.fps > 0, JSON.stringify(row));
    await page.click('.bench button');
    await page.waitForSelector('.bench button:text("Copied")');
    assert.match(await world(() => navigator.clipboard.readText()), /^pendulum +51 /m);
  });
}

await withApp({ width, height, renderScale }, dir ? photograph : walkThrough);
