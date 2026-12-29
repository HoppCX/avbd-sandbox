// Turns finished pictures into the frames of an animated WebP: scales them down, fades the end into the beginning, keeps of every picture only
// the part that has changed, and has the browser compress that.
import { newPage } from '../browser.mjs';
import { durations, seam } from './course.mjs';
import { animate } from './webp.mjs';

/** Pixels along the sides of the tiles in which changes are looked for. Even, because frames have to begin at even pixels. */
const TILE = 8;
/** Changed pixels that make a changed tile. A single one is noise. */
const FEW = 2;
/** From this share of the picture on, the rest is stored along with it. */
const MOST = 0.75;

/** Runs in the page: sets up `window.darkroom`. */
function equip({ width, height, quality, noise, TILE, FEW, MOST }) {
  const canvas = new OffscreenCanvas(width, height), pen = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  /** The first picture, and what a viewer sees before the next frame. */
  let first = null, seen = null;

  /** The smallest rectangle of tiles with everything in it that differs visibly from what is seen. */
  const changed = (now) => {
    if (!seen) return { x: 0, y: 0, w: width, h: height };
    let left = width, top = height, right = 0, bottom = 0;
    for (let y = 0; y < height; y += TILE) {
      for (let x = 0; x < width; x += TILE) {
        const xEnd = Math.min(width, x + TILE), yEnd = Math.min(height, y + TILE);
        let count = 0;
        for (let v = y; v < yEnd && count < FEW; v++) {
          for (let i = 4 * (v * width + x), end = i + 4 * (xEnd - x); i < end; i += 4) {
            if (Math.max(Math.abs(now[i] - seen[i]), Math.abs(now[i + 1] - seen[i + 1]), Math.abs(now[i + 2] - seen[i + 2])) > noise) count++;
          }
        }
        if (count < FEW) continue;
        left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, xEnd); bottom = Math.max(bottom, yEnd);
      }
    }
    if (right === 0) return null;
    const w = right - left, h = bottom - top;
    return w * h > MOST * width * height ? { x: 0, y: 0, w: width, h: height } : { x: left, y: top, w, h };
  };

  /** `share` of the first picture shows through. Resolves to null if nothing has changed. */
  const develop = async (png, share) => {
    const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob(), { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
    pen.drawImage(picture, 0, 0);
    if (first && share > 0) {
      pen.globalAlpha = share;
      pen.drawImage(first, 0, 0);
      pen.globalAlpha = 1;
    }
    first ??= picture;
    const now = pen.getImageData(0, 0, width, height).data, part = changed(now);
    if (!part) return null;
    const { x, y, w, h } = part;
    // Only what is stored counts as seen, so that a change too slow to notice between two frames is not lost.
    seen ??= now;
    for (let v = y; v < y + h; v++) seen.set(now.subarray(4 * (v * width + x), 4 * (v * width + x + w)), 4 * (v * width + x));
    const cut = new OffscreenCanvas(w, h);
    cut.getContext('2d', { alpha: false }).drawImage(canvas, -x, -y);
    const reader = new FileReader();
    reader.readAsDataURL(await cut.convertToBlob({ type: 'image/webp', quality }));
    await new Promise((resolve) => { reader.onload = resolve; });
    return { x, y, area: w * h, webp: String(reader.result).split(',')[1] };
  };
  Object.assign(window, { darkroom: develop });
}

/**
 * @param {import('playwright').Browser} browser
 * @param {AsyncIterable<string>} pictures PNG in base64, of any size
 * @param {{ size: readonly [number, number], fps: number, count: number, quality: number, noise?: number, fade?: number }} options
 *   `count`: how many pictures there will be; `noise`: differences up to this (of 255) are none; `fade`: seconds at the end that turn into the first picture
 * @returns {Promise<{ file: Buffer, stored: number }>} `stored`: share of all the pixels that is in the file
 */
export async function develop(browser, pictures, { size: [width, height], fps, count, quality, noise = 6, fade = 0.4 }) {
  const page = await newPage(browser, {});
  await page.evaluate(equip, { width, height, quality, noise, TILE, FEW, MOST });
  /** @type {import('./webp.mjs').Frame[]} */
  const frames = [];
  const stay = durations(count, fps), over = Math.min(count - 1, Math.round(fade * fps));
  let i = 0, area = 0;
  for await (const png of pictures) {
    const part = await page.evaluate(([data, share]) => /** @type {any} */ (window).darkroom(data, share), [png, seam(i, count, over)]);
    const duration = stay[i++];
    if (!part) {
      frames.at(-1).duration += duration;
      continue;
    }
    area += part.area;
    frames.push({ webp: Buffer.from(part.webp, 'base64'), x: part.x, y: part.y, duration });
  }
  if (page.problems.length > 0) throw new Error(page.problems[0]);
  await page.close();
  if (i !== count) throw new Error(`There were ${i} pictures instead of ${count}.`);
  return { file: animate(frames, { width, height }), stored: area / (count * width * height) };
}
