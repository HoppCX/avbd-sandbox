// Takes the pictures for the list of scenes: every entry of the catalogue at a telling moment, without the interface.
//   node tools/thumbnails.mjs [id ...]      all of them, or only the ones named
import { mkdir, writeFile } from 'node:fs/promises';
import { advance, settled, withApp } from './browser.mjs';

const SIZE = { width: 640, height: 400 };
const QUALITY = 0.82;
const DEFAULT_TICK = 90;
/** An exercise shows what is there to be solved. */
const EXERCISE_TICK = 4;
/** When to press the button, in ticks. */
const MOMENTS = {
  amphora: 212, wall: 70, siege: 178, cards: 60, pile: 70, arch: 105, piles: 60, domino: 150, chainmail: 100, clothrain: 80, table: 6, curtain: 190, mangle: 250, flag: 210,
  walker: 75, suspension: 455, crane: 90, contraption: 1752, tensegrity: 74, drum: 150, pendulum: 30, avalanche: 150, stress: 60, 'lab-fig7': 245, 'lab-fig8': 300,
};
/** A picture this small does not need the largest scenes, and a computer without a graphics card would take all night. */
const MOST_BODIES = 4000;

const wanted = process.argv.slice(2);
const directory = new URL('../public/scenes/', import.meta.url);
await mkdir(directory, { recursive: true });

await withApp(SIZE, async (open) => {
  const first = await open('scene=cards');
  const catalog = await first.evaluate(() => window.__avbd.state.catalog.value.filter((d) => d.category !== 'own').map((d) => ({ id: d.id, options: (d.options ?? []).map((o) => ({ id: o.id, value: o.value })) })));
  await first.close();
  for (const { id, options } of catalog) {
    if (wanted.length > 0 && !wanted.includes(id)) continue;
    const start = Date.now();
    const chosen = options.map((o) => `o.${o.id}=${o.id === 'count' ? Math.min(o.value, MOST_BODIES) : o.value}`);
    const page = await open([`scene=${id}`, ...chosen].join('&'));
    // Nobody looks at the way there.
    await page.evaluate(() => { window.__avbd.state.ui.visible.value = false; window.__avbd.actions.setView('renderScale', 0.25); });
    const end = await page.evaluate(() => { const world = /** @type {any} */ (window.__avbd.app.world); return world.lab ? Math.round((0.7 * world.lab.figure.def.duration) / world.params.dt) : null; });
    await advance(page, MOMENTS[id] ?? end ?? (id.startsWith('ex-') ? EXERCISE_TICK : DEFAULT_TICK));
    await page.evaluate(() => window.__avbd.actions.setView('renderScale', 1));
    await settled(page);
    const picture = await page.evaluate(async ([{ width, height }, quality]) => {
      const bitmap = await createImageBitmap(await window.__avbd.app.capture(), { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/webp', quality })).arrayBuffer());
      return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
    }, [SIZE, QUALITY]);
    if (page.problems.length > 0) throw new Error(`${id}: ${page.problems[0]}`);
    await writeFile(new URL(`${id}.webp`, directory), Buffer.from(picture, 'base64'));
    console.log(`${id} (${((Date.now() - start) / 1000).toFixed(0)} s)`);
    await page.close();
  }
});
