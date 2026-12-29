// Solves the exercises in a real browser, with real pointer events, by the plays of tests/play that also run on the processor.
//   node tools/exercises.mjs [id ...]            all plays that solve something, or those of the exercises named
//   SHOW=<directory> node tools/exercises.mjs    takes pictures of the beginning and the end. SIZE=390x844 TOUCH=1 THEME=night change the visitor
//   ALL=1                                        also the tricks that must not work
//   PLAY="all four"                              only the plays with this in their name
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, withApp } from './browser.mjs';
import { PLAYS } from '../tests/play/plays.ts';

const wanted = process.argv.slice(2), show = process.env.SHOW;
const [width, height] = (process.env.SIZE ?? '1200x750').split('x').map(Number);
const touch = Boolean(process.env.TOUCH);
/** Ticks between two moves of the pointer. */
const EVERY = 3;
const DT = 1 / 60;

if (show) await mkdir(show, { recursive: true });

/** Runs time on by hand, a frame for every tick, so that a slow computer plays the same game as a fast one. */
const run = (page, ticks) => page.evaluate(async (n) => {
  const app = /** @type {any} */ (window.__avbd.app);
  app.loop.stop();
  // The solver, the picks and the hand need the frame, but nobody looks at the picture, which a processor takes longest for.
  app.renderer.render = () => true;
  for (let i = 0; i < n; i++) {
    while (app.world.pending) await new Promise((r) => setTimeout(r, 5));
    if (app.state.playing.value) app.tick();
    app.draw(1, 1 / 60);
    await app.idle();
    // Answers of the graphics card arrive as tasks of their own.
    await new Promise((r) => setTimeout(r, 0));
  }
}, ticks);

const project = (page, point) => page.evaluate((p) => {
  const { camera } = window.__avbd.app, { eye, fov } = camera.state(), { right, up, forward } = camera.basis(), { clientWidth: w, clientHeight: h } = document.querySelector('#view');
  const d = p.map((x, i) => x - eye[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], depth = dot(d, forward) * Math.tan(fov / 2);
  return { x: (w + (h * dot(d, right)) / depth) / 2, y: ((1 - dot(d, up) / depth) * h) / 2, depth: dot(d, forward) };
}, point);

/** A hand that only knows the mouse, or one finger, and the keyboard. */
class PageHand {
  page; scene; cdp;
  constructor(page, scene, cdp) {
    this.page = page;
    this.scene = scene;
    this.cdp = cdp;
  }
  async down({ x, y }) {
    if (!this.cdp) {
      await this.page.mouse.move(x, y);
      await run(this.page, 4);
      return this.page.mouse.down();
    }
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await this.page.waitForTimeout(200); // until it is sure that no second finger comes
  }
  move({ x, y }) { return this.cdp ? this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] }) : this.page.mouse.move(x, y); }
  up() { return this.cdp ? this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) : this.page.mouse.up(); }
  where(body) { return this.page.evaluate(async (b) => Array.from((await window.__avbd.app.world.readState()).poses.subarray(8 * b, 8 * b + 3)), body); }
  wait(seconds) { return run(this.page, Math.round(seconds / DT)); }
  async tool(id) {
    const name = { grab: 'Grab', throw: 'Throw', spawn: 'Spawn', blast: 'Blast', cut: 'Cut', link: 'Link', remove: 'Remove' }[id];
    await this.page.locator(`.transport-tools [aria-label="${name}"]`).click();
    await this.page.evaluate(() => { window.__avbd.state.ui.toolOptionsOpen.value = false; });
    await run(this.page, 1);
  }
  async throwAt(point, hold = 0) {
    await this.down(await project(this.page, point));
    await this.wait(Math.max(hold, 0.05));
    await this.up();
    await run(this.page, 1);
  }
  async drag(from, way, speed = 0.5, rest = 0.2) {
    await this.down(await project(this.page, from));
    for (let i = 0; i < 40 && !(await this.page.evaluate(() => window.__avbd.app.tools.holding)); i++) await run(this.page, 1);
    assert.ok(await this.page.evaluate(() => window.__avbd.app.tools.holding), `there is nothing to hold at ${from}`);
    let now = from;
    for (const next of way) {
      const length = Math.hypot(...next.map((x, i) => x - now[i])), steps = Math.max(1, Math.ceil(length / speed / DT / EVERY));
      for (let i = 1; i <= steps; i++) {
        const at = await project(this.page, now.map((x, k) => x + ((next[k] - x) * i) / steps));
        await this.move(at);
        // The wheel brings the hand closer or further away.
        const depth = await this.page.evaluate(() => /** @type {any} */ (window.__avbd.app.tools).grabbed?.depth);
        const turns = -Math.log(at.depth / depth) / 0.0008;
        if (!this.cdp && Math.abs(turns) > 1) await this.page.mouse.wheel(0, turns);
        await run(this.page, EVERY);
      }
      now = next;
    }
    await this.wait(rest);
    await this.up();
    await run(this.page, 1);
  }
  async stroke(from, to) {
    const a = await project(this.page, from), b = await project(this.page, to);
    await this.down(a);
    await run(this.page, 3);
    for (let i = 1; i <= 6; i++) {
      await this.move({ x: a.x + ((b.x - a.x) * i) / 6, y: a.y + ((b.y - a.y) * i) / 6 });
      await run(this.page, 2);
    }
    await run(this.page, 4);
    await this.up();
    await run(this.page, 4);
    // Whoever plays sees whether the piece has arrived.
    for (let i = 0; i < 600 && (await this.page.evaluate(() => window.__avbd.app.tools.waiting)); i++) await run(this.page, 1);
  }
  async key(key, seconds) {
    await this.page.keyboard.down(key);
    await this.wait(seconds);
    await this.page.keyboard.up(key);
  }
  param(key, value) { return this.page.evaluate(([k, v]) => window.__avbd.actions.setParam(/** @type {any} */ (k), /** @type {any} */ (v)), [key, value]); }
  async playing(on) {
    if ((await this.page.evaluate(() => window.__avbd.state.playing.value)) !== on) await this.page.locator('.transport .is-primary').click();
  }
  state() { return this.page.evaluate(() => { const e = window.__avbd.state.exercise.value; return e.outcome ? 'solved' : e.lost ? 'lost' : 'open'; }); }
}

/** A picture as a visitor sees it. */
async function shoot(page, path) {
  await page.evaluate(() => { const { app, state } = window.__avbd; state.playing.value = false; delete /** @type {any} */ (app).renderer.render; /** @type {any} */ (app).shown = ''; app.loop.start(); });
  await page.waitForTimeout(1500);
  await settled(page).catch(() => {});
  await page.screenshot({ path });
}

const failed = [];
await withApp({ width, height, renderScale: show ? 1 : 0.15 }, async (open) => {
  for (const play of PLAYS) {
    if (wanted.length > 0 ? !wanted.includes(play.exercise) : false) continue;
    if (!play.name.includes(process.env.PLAY ?? '')) continue;
    if (!process.env.ALL && play.ends !== 'solved') continue;
    const start = Date.now(), page = await open(`scene=${play.exercise}`), name = join(show ?? '.', `${play.exercise}-${width}`);
    const still = await page.evaluate((theme) => {
      const { state, actions } = window.__avbd;
      if (theme) actions.setView('theme', theme);
      state.playing.value = !state.scene.value.still;
      return Boolean(state.scene.value.still);
    }, /** @type {any} */ (process.env.THEME ?? null));
    await run(page, still ? 2 : 20);
    if (show) {
      await shoot(page, `${name}-start.png`);
      await page.evaluate((on) => { window.__avbd.state.playing.value = on; }, !still);
      await run(page, 1);
    }
    const scene = await page.evaluate(() => ({ bodies: window.__avbd.app.world.scene.bodies.map(({ pos, mass, motion }) => ({ pos, mass, motion })) }));
    const cdp = touch ? await page.context().newCDPSession(page) : null, hand = new PageHand(page, scene, cdp);
    let report;
    try {
      await play.run(/** @type {any} */ (hand));
      await run(page, 6);
      const how = await hand.state(), said = await page.evaluate(() => { const { outcome, lost, say } = window.__avbd.state.exercise.value; return { outcome, lost, say }; });
      report = `${how} ${JSON.stringify(said)}`;
      if (how !== play.ends || (play.marks && said.outcome.marks < play.marks) || page.problems.length > 0) failed.push(play.name);
    } catch (e) {
      report = String(e);
      failed.push(play.name);
    }
    if (show) await shoot(page, `${name}-${play.ends}.png`);
    console.log(`${failed.includes(play.name) ? 'BAD' : 'ok '} ${play.exercise}: ${play.name} (${((Date.now() - start) / 1000).toFixed(0)} s) ${report} ${page.problems.join('\n')}`);
    await page.close();
  }
});
if (failed.length > 0) throw new Error(`Not as it should be: ${failed.join('; ')}`);
