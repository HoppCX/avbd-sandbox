// Draws a few scenes at fixed ticks from fixed cameras and compares them with the pictures in tests/pictures.
//   node tools/pictures.mjs <dir>           compares; <dir> gets what was drawn and, where it differs, a map of the differences
//   node tools/pictures.mjs --store         renews the stored pictures, after a change of the picture that was meant. Look at them before committing.
//   Names after that ("wall-day mangle") limit either to those pictures.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { advance, settled, withApp } from './browser.mjs';

const [target, ...only] = process.argv.slice(2);
if (!target) throw new Error('A directory for the pictures, or --store?');
const store = target === '--store';
const stored = new URL('../tests/pictures/', import.meta.url);

/** Mostly the first moment, which owes nothing to the solver. The others move smoothly: where bodies collide, the last bit of a sum decides what is next. */
const PICTURES = [
  { name: 'wall-day', hash: 'scene=wall', theme: 'day', tick: 0 },
  { name: 'wall-night', hash: 'scene=wall', theme: 'night', tick: 0 },
  { name: 'crane', hash: 'scene=crane', theme: 'day', tick: 0 },
  { name: 'arch', hash: 'scene=arch', theme: 'night', tick: 0 },
  { name: 'chainmail', hash: 'scene=chainmail', theme: 'day', tick: 0 },
  { name: 'mangle', hash: 'scene=mangle', theme: 'day', tick: 0 },
  { name: 'pendulum', hash: 'scene=pendulum', theme: 'day', tick: 30 },
  { name: 'flag', hash: 'scene=flag', theme: 'night', tick: 30 },
];
/** A channel may be off by this much (of 255) from everything the other picture has within a pixel: graphics cards and drivers round differently. */
const TOLERANCE = 20;
/** Share of the pixels that may be off by more. */
const ALLOWED = 0.002;

/** Runs in the page. */
async function compare([drawnUrl, wantedUrl, tolerance]) {
  const load = async (url) => {
    const bitmap = await createImageBitmap(await (await fetch(url)).blob());
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext('2d');
    context.drawImage(bitmap, 0, 0);
    return { width, height, data: context.getImageData(0, 0, width, height).data };
  };
  const a = await load(drawnUrl), b = await load(wantedUrl), { width, height } = a;
  if (b.width !== width || b.height !== height) return { share: 1, map: null };
  /** Is the pixel of `p` outside of what `q` shows around it? */
  const strange = (p, q, x, y) => {
    for (let c = 0; c < 3; c++) {
      let lo = 255, hi = 0;
      for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
          const value = q.data[(v * width + u) * 4 + c];
          lo = Math.min(lo, value);
          hi = Math.max(hi, value);
        }
      }
      const value = p.data[(y * width + x) * 4 + c];
      if (value < lo - tolerance || value > hi + tolerance) return true;
    }
    return false;
  };
  const map = new ImageData(width, height);
  let off = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4, bad = strange(a, b, x, y) || strange(b, a, x, y);
      if (bad) off++;
      const grey = 200 + (a.data[at] + a.data[at + 1] + a.data[at + 2]) / 14;
      map.data.set(bad ? [220, 0, 60, 255] : [grey, grey, grey, 255], at);
    }
  }
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d').putImageData(map, 0, 0);
  return { share: off / (width * height), map: btoa(Array.from(new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer()), (b) => String.fromCharCode(b)).join('')) };
}

const png = (bytes) => `data:image/png;base64,${bytes.toString('base64')}`;
const changed = [];
await mkdir(store ? stored : target, { recursive: true });
await withApp({ width: 640, height: 400 }, async (open) => {
  for (const { name, hash, theme, tick } of PICTURES) {
    if (only.length > 0 && !only.includes(name)) continue;
    const start = Date.now();
    const page = await open(hash);
    await page.evaluate((theme) => {
      const { actions, state } = window.__avbd;
      state.ui.visible.value = false; // the picture is of the scene, wherever the panels may be
      state.adaptive.value = false;
      actions.setView('theme', theme);
      actions.resetCamera();
    }, theme);
    await page.evaluate(() => window.__avbd.actions.reset());
    await page.evaluate(() => window.__avbd.ready());
    await advance(page, tick);
    await settled(page);
    const drawn = Buffer.from(await page.evaluate(async () => btoa(Array.from(new Uint8Array(await (await window.__avbd.app.capture()).arrayBuffer()), (b) => String.fromCharCode(b)).join(''))), 'base64');
    if (page.problems.length > 0) throw new Error(`${name}: ${page.problems[0]}`);
    await writeFile(store ? new URL(`${name}.png`, stored) : join(target, `${name}.png`), drawn);
    let verdict = store ? 'stored' : 'nothing to compare it with yet';
    if (!store && existsSync(new URL(`${name}.png`, stored))) {
      const { share, map } = await page.evaluate(compare, /** @type {[string, string, number]} */ ([png(drawn), png(await readFile(new URL(`${name}.png`, stored))), TOLERANCE]));
      verdict = `${(100 * share).toFixed(3)} % of the pixels differ`;
      if (share > ALLOWED) {
        changed.push(name);
        verdict = `BAD ${verdict}`;
        if (map) await writeFile(join(target, `${name}-differences.png`), Buffer.from(map, 'base64'));
      }
    }
    console.log(`${name}: ${verdict} (${((Date.now() - start) / 1000).toFixed(0)} s)`);
    await page.close();
  }
});
if (changed.length > 0) throw new Error(`Not as stored: ${changed.join(', ')}. If that was meant, renew them: node tools/pictures.mjs --store ${changed.join(' ')}`);
