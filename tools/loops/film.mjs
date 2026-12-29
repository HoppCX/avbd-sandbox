// Takes the pictures for the loops one by one. Both functions yield finished frames, PNG in base64, however long each of them took.
import { newPage, openApp } from '../browser.mjs';
import { holdTime, stopAnimations } from './clock.mjs';
import { viewAt } from './course.mjs';

/**
 * Films a scene of the application without its interface: exact ticks, or moments between two of them, seen by a camera of its own.
 * @param {import('playwright').Browser} browser
 * @param {string} address of the application
 * @param {object} shot
 * @param {string} shot.scene
 * @param {Record<string, number>} [shot.options] of the scene
 * @param {Record<string, unknown>} [shot.params] of the solver, where they differ from those of the scene
 * @param {Partial<import('../../src/render/types.ts').ViewSettings>} [shot.view] theme, lighting and the like
 * @param {readonly [number, number]} shot.size CSS pixels
 * @param {number} shot.pixelRatio device pixels per CSS pixel, at most 2
 * @param {readonly import('./course.mjs').CameraKey[]} [shot.camera] default: the scene's own opening view
 * @param {boolean} [shot.follow] the camera travels along with the body that the scene follows, over the ground, and its targets are relative to that
 * @param {readonly number[]} shot.moments what each frame shows, in ticks since the start
 * @returns {AsyncGenerator<string>}
 */
export async function* filmScene(browser, address, { scene, options = {}, params = {}, view = {}, size: [width, height], pixelRatio, camera, follow = false, moments }) {
  const text = (value) => (typeof value === 'boolean' ? Number(value) : value);
  const hash = [`scene=${scene}`, ...Object.entries(options).map(([k, v]) => `o.${k}=${v}`), ...Object.entries(params).map(([k, v]) => `p.${k}=${text(v)}`)].join('&');
  const page = await openApp(browser, address, hash, { width, height, pixelRatio });
  const about = await page.evaluate(async (settings) => {
    const { actions, app, state } = window.__avbd, inside = /** @type {any} */ (app);
    app.loop.stop();
    state.ui.visible.value = false;
    for (const [key, value] of Object.entries(settings)) actions.setView(/** @type {any} */ (key), value);
    if (settings.lighting === 'traced') await inside.renderer.prepareTracing();
    // The interface leaves in its own time, and the camera has to know that it is gone.
    await new Promise(requestAnimationFrame);
    return { scene: state.scene.value.id, view: app.world.scene.camera, companion: app.world.scene.follow ?? null };
  }, view);
  if (about.scene !== scene) throw new Error(`There is no scene called ${scene}.`);
  if (follow && about.companion === null) throw new Error(`The scene ${scene} has no body to follow.`);
  const keys = camera ?? [about.view];
  let ticks = 0;
  for (const [i, moment] of moments.entries()) {
    const due = Math.ceil(moment);
    const picture = await page.evaluate(async ({ run, alpha, view, companion }) => {
      const { advance, app } = window.__avbd, inside = /** @type {any} */ (app);
      if (run > 0) await advance(run);
      app.loop.stop(); // advance() has started it again, but no frame has come yet
      if (companion !== null) {
        const { device } = inside.gpu, { posesPrev, posesCurr } = app.world.render, enc = device.createCommandEncoder();
        const copy = device.createBuffer({ size: 32, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        [posesPrev, posesCurr].forEach((poses, k) => enc.copyBufferToBuffer(poses, companion * 32, copy, 16 * k, 16));
        device.queue.submit([enc.finish()]);
        await copy.mapAsync(GPUMapMode.READ);
        const p = new Float32Array(copy.getMappedRange()), [x, y, z] = view.target;
        view.target = [x + p[0] + (p[4] - p[0]) * alpha, y, z + p[2] + (p[6] - p[2]) * alpha];
        copy.destroy();
      }
      app.camera.frame(view, true);
      inside.shown = ''; // draw, whether anything has changed or not
      inside.draw(alpha, 0);
      // Rays gather over some frames; everything else is finished with the first.
      if (inside.renderer.settleFrames > 2) for (let n = inside.renderer.settleFrames; n > 0; n--) { await app.idle(); inside.draw(alpha, 0); }
      if (inside.renderer.missing > 0) throw new Error('A part of the picture is not compiled.');
      // The canvas can be read only in the task that has drawn it.
      const blob = new Promise((resolve) => { /** @type {HTMLCanvasElement} */ (inside.canvas).toBlob(resolve, 'image/png'); });
      const reader = new FileReader();
      reader.readAsDataURL(await blob);
      await new Promise((resolve) => { reader.onload = resolve; });
      return String(reader.result).split(',')[1];
    }, { run: due - ticks, alpha: moment - (due - 1), view: viewAt(keys, i / Math.max(1, moments.length - 1)), companion: follow ? about.companion : null });
    ticks = Math.max(ticks, due);
    if (page.problems.length > 0) throw new Error(page.problems[0]);
    yield picture;
  }
  await page.close();
}

/** Real milliseconds that one beat may wait for the machine. A page that is still busy then waits for a timer of its own, and time has to go on. */
const PATIENCE = 3000;
/** Longest beat, ms: a page that counts its frames expects about 60 a second and drops time below 30. */
const LONGEST_BEAT = 1000 / 30;

/**
 * Films any page as a visitor sees it, interface included, on a clock of its own: every frame is exactly 1 / fps later than the one before.
 * @param {import('playwright').Browser} browser
 * @param {string} url
 * @param {object} shot
 * @param {readonly [number, number]} shot.window CSS pixels
 * @param {number} shot.fps
 * @param {number} shot.count frames
 * @param {number} [shot.pixelRatio] device pixels per CSS pixel
 * @param {number} [shot.from] seconds that pass between `ready` and the first frame
 * @param {'day' | 'night'} [shot.theme] what the visitor's computer prefers
 * @param {string} [shot.ready] an expression that becomes true in the page when the film may begin. Default: the scene is there and time passes in it
 * @param {string} [shot.busy] an expression that is true while the machine is behind with the picture
 * @returns {AsyncGenerator<string>}
 */
export async function* filmPage(browser, url, { window: [width, height], fps, count, pixelRatio = 1, from = 0, theme = 'day', ready = READY, busy = BUSY }) {
  const page = await newPage(browser, { viewport: { width, height }, deviceScaleFactor: pixelRatio, colorScheme: theme === 'night' ? 'dark' : 'light' });
  const cdp = await page.context().newCDPSession(page);
  await page.addInitScript(holdTime);
  await stopAnimations(cdp);
  await page.goto(url);
  const beats = Math.ceil(1000 / fps / LONGEST_BEAT - 1e-9);
  const beat = async (/** @type {number} */ ms, /** @type {number} */ patience) => {
    await page.evaluate((ms) => /** @type {any} */ (window).__clock.beat(ms), ms);
    const start = Date.now();
    while (Date.now() - start < patience && await page.evaluate(busy)) await page.waitForTimeout(10);
    await page.evaluate(() => window.__avbd?.app.idle().then(() => {}));
  };
  // Compiling takes as long as it takes. Until the film begins the page sees as much time pass as a visitor would, though never much at once.
  const start = Date.now();
  let last = start;
  while (!await page.evaluate(ready)) {
    if (Date.now() - start > 240_000) throw new Error(`${url} does not get ready.\n${page.problems.join('\n')}`);
    const now = Date.now();
    await beat(Math.min(100, Math.max(1, now - last)), 0);
    last = now;
  }
  const pass = async (/** @type {number} */ frames) => { for (let i = 0; i < frames * beats; i++) await beat(1000 / fps / beats, PATIENCE); };
  await pass(Math.round(from * fps));
  for (let i = 0; i < count; i++) {
    if (i > 0) await pass(1);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    if (page.problems.length > 0) throw new Error(page.problems[0]);
    yield data;
  }
  await page.close();
}

/** The scene has arrived and its solver is compiled. */
const READY = '!!window.__avbd && window.__avbd.app.running && !window.__avbd.state.loading.value';
/** Something is being compiled or set up. */
const BUSY = '(() => { const h = window.__avbd; return !!h && (!!h.state.loading.value || !!h.app.renderer?.missing || !!h.app.world?.pending); })()';
