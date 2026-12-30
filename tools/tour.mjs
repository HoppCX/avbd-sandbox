// Visits every plate of the catalogue in one sitting, as somebody leafing through them would: each is loaded as it stands, runs for a few ticks
// and has to stay finite and free of errors. Fails after the last one, so that one broken scene does not hide the next.
//   node tools/tour.mjs [n/count] [id ...]      "2/3": every third plate, beginning with the second
import { withApp } from './browser.mjs';

const args = process.argv.slice(2);
const [turn, count] = /^\d+\/\d+$/.test(args[0] ?? '') ? args.shift().split('/').map(Number) : [1, 1];
const TICKS = 6;
/** Without a graphics card the largest scenes would take minutes. Their full size is a matter of memory and speed, not of right and wrong. */
const MOST_BODIES = 6000;

const broken = [];
await withApp({ width: 640, height: 400, renderScale: 0.5 }, async (open) => {
  let page = await open('scene=cards');
  const catalog = await page.evaluate(() => window.__avbd.state.catalog.value.map((d) => ({ id: d.id, options: (d.options ?? []).map(({ id, value }) => ({ id, value })) })));
  const chosen = args.length > 0 ? catalog.filter((d) => args.includes(d.id)) : catalog.filter((_, i) => i % count === turn - 1);
  if (chosen.length === 0) throw new Error('There is no such plate.');
  for (const { id, options } of chosen) {
    const start = Date.now();
    const full = options.find((o) => o.id === 'count' && o.value > MOST_BODIES);
    let report;
    try {
      report = await page.evaluate(async ([id, most, ticks]) => {
        const { actions, app, state, advance, ready, errors } = window.__avbd;
        const before = app.world;
        if (most) location.hash = `scene=${id}&o.count=${most}`;
        else actions.loadScene(id);
        const arrived = performance.now() + 240_000;
        while (app.world === before || state.scene.value?.id !== id || state.loading.value) {
          if (performance.now() > arrived) throw new Error(`still ${state.loading.value?.label ?? 'nothing'} after four minutes; the last notice: ${state.notice.value?.text}`);
          await new Promise((r) => setTimeout(r, 30));
        }
        state.playing.value = false;
        await ready();
        const world = /** @type {any} */ (app.world);
        if (world.run) await world.run(ticks);
        else await advance(ticks);
        // The figures of the lab live on the processor.
        const states = world.run ? [world.client.poses] : Object.values(await world.readState());
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        await app.idle();
        return {
          finite: states.every((a) => a.length > 0 && a.every(Number.isFinite)), status: state.status.value.kind, errors: [...errors],
          bodies: world.bodyCount, tick: world.stats.tick, contacts: world.stats.contacts, overflow: world.stats.overflow,
        };
      }, /** @type {const} */ ([id, full ? MOST_BODIES : 0, TICKS]));
    } catch (e) {
      report = { failed: String(e) };
    }
    const problems = page.problems.splice(0);
    const ok = report.finite && report.status === 'running' && (report.bodies > 0 || id === 'blank') && report.errors.length === 0 && problems.length === 0;
    console.log(`${ok ? 'ok ' : 'BAD'} ${id} (${((Date.now() - start) / 1000).toFixed(1)} s) ${JSON.stringify(report)}`);
    if (ok) continue;
    for (const p of new Set(problems)) console.log(`      ${p}`);
    broken.push(id);
    // The next plate should not have to answer for this one.
    await page.close();
    page = await open('scene=cards');
  }
});
if (broken.length > 0) throw new Error(`Broken: ${broken.join(', ')}`);
