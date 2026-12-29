// How much graphics memory the application asks for: every scene, and the picture in windows of many sizes. On a graphics card made of paper
// (fake-gpu.mjs), so the numbers are exactly the buffers and textures requested; drivers round up, and the browser adds the canvas.
// The past of a scene (src/gpu/history.ts) is left out: it takes as much as it is granted.
//   node tools/memory.mjs      prints the tables of docs/ARCHITECTURE.md; fails if something is beyond what every graphics card has
import { withPaperGpu } from './paper.mjs';

/** @type {[string, number, number, number][]} Name, width, height, density. */
const WINDOWS = [
  ['Phone, 390 × 844 at 3×', 390, 844, 3], ['Tablet, 1024 × 1366 at 2×', 1024, 1366, 2], ['1280 × 800', 1280, 800, 1], ['1920 × 1080', 1920, 1080, 1],
  ['2560 × 1440', 2560, 1440, 1], ['Laptop, 1512 × 982 at 2×', 1512, 982, 2], ['3840 × 2160', 3840, 2160, 1],
];
/** @param {number} bytes */
const MB = (bytes) => (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0);

await withPaperGpu({}, async (open) => {
  const page = await open('scene=wall');
  await page.evaluate(() => { window.__avbd.state.adaptive.value = false; });
  const rows = await page.evaluate(async () => {
    const { actions, app, ready, advance } = window.__avbd;
    const { live } = /** @type {any} */ (window).__fake;
    const measure = async () => {
      await advance(2);
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
      const sizes = [...live].filter((r) => r.format === undefined && !r.label?.startsWith('history')).map((r) => r.bytes);
      return { bodies: app.world?.bodyCount ?? 0, bytes: sizes.reduce((a, b) => a + b, 0), largest: Math.max(...sizes) };
    };
    const out = [];
    for (const def of app.state.catalog.value) {
      actions.loadScene(def.id);
      await ready();
      const usual = await measure();
      for (const o of def.options ?? []) { actions.setOption(o.id, o.max); await ready(); }
      out.push({ title: def.title, usual, most: await measure() });
    }
    return out;
  });
  console.log('| Scene | Moving bodies | Buffers, MB | The largest one, MB | Bodies at the largest settings | Buffers, MB | The largest one, MB |');
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const { title, usual, most } of rows) {
    console.log(`| ${[title, ...[usual, most].flatMap((m) => [m.bodies.toLocaleString('en'), MB(m.bytes), MB(m.largest)])].join(' | ')} |`);
  }
  const problems = [...page.problems, ...await page.evaluate(() => [.../** @type {any} */ (window).__fake.problems])];
  for (const p of problems) console.error(p);
  process.exitCode = problems.length === 0 ? 0 : 1;
});

console.log('\n| Window | Million pixels drawn | Raster lighting, MB | Traced lighting, MB |\n| --- | ---: | ---: | ---: |');
for (const [name, width, height, deviceScaleFactor] of WINDOWS) {
  await withPaperGpu({ width, height, deviceScaleFactor }, async (open) => {
    const page = await open('scene=pendulum');
    const [pixels, raster, traced] = await page.evaluate(async () => {
      const { actions, state } = window.__avbd;
      const { live } = /** @type {any} */ (window).__fake;
      /** @param {'raster' | 'traced'} lighting */
      const measure = async (lighting) => {
        actions.setView('lighting', lighting);
        await new Promise((r) => setTimeout(r, 1500)); // its pipelines come one by one, and its textures after them
        return [...live].filter((r) => r.format !== undefined).reduce((sum, r) => sum + r.bytes, 0);
      };
      state.adaptive.value = false; // or a slow computer gets fewer pixels
      const raster = await measure('raster');
      const depth = [...live].find((r) => r.label === 'linear depth');
      return [depth.width * depth.height, raster, await measure('traced')];
    });
    console.log(`| ${name} | ${(pixels / 1e6).toFixed(1)} | ${MB(raster)} | ${MB(traced)} |`);
  });
}
