// Films the loops for the README: scenes of the running application, frame by frame at a fixed time step, as short animated WebP files.
//   node tools/loops.mjs [name ...]             all of them, or only the ones named, to docs/images/loops
//   node tools/loops.mjs --draft [name ...]     a third of the frames at half the size, to test-results/loops
// A computer without a graphics card takes seconds for each frame. The film does not show it.
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { withBrowser } from './browser.mjs';
import { moments } from './loops/course.mjs';
import { develop } from './loops/darkroom.mjs';
import { filmPage, filmScene } from './loops/film.mjs';

/**
 * @typedef {object} Common
 * @property {string} name of the file
 * @property {readonly [number, number]} size of the film in pixels
 * @property {number} fps
 * @property {number} quality of the compression, 0 to 1
 * @property {number} [noise] differences up to this (of 255) are not stored; default 6
 * @property {number} [fade] seconds in which the end turns into the beginning; default 0.4
 *
 * @typedef {object} SceneLoop a scene on its own
 * @property {string} scene
 * @property {Record<string, number>} [options] of the scene
 * @property {Partial<import('../src/scene/types.ts').SolverParams>} [params] of the solver, where they differ from those of the scene
 * @property {Partial<import('../src/render/types.ts').ViewSettings>} [view] { theme: 'night' }, { lighting: 'traced' } and the like
 * @property {number} first tick on show
 * @property {number} ticks from the first to the last frame
 * @property {number | import('./loops/course.mjs').PaceKeys} [pace] simulated seconds per second: a number, or [ticks since the first, pace] with soft changes
 * @property {readonly import('./loops/course.mjs').CameraKey[]} [camera] at shares 0 to 1 of the film; default: the opening view of the scene
 * @property {boolean} [follow] the camera travels with the body that the scene follows, and its targets are measured from there
 *
 * @typedef {object} PageLoop the page with its interface
 * @property {string} page what stands after the # in the address
 * @property {readonly [number, number]} window of the visitor, CSS pixels
 * @property {number} seconds
 * @property {number} [from] seconds after the scene has arrived
 * @property {'day' | 'night'} [theme]
 * @property {string} [ready] expression that says in the page when the film may begin, see filmPage()
 */

/** @type {readonly (Common & (SceneLoop | PageLoop))[]} */
const LOOPS = [
  {
    // Seen from behind, where the bricks land. The balls arrive at ticks 15, 18 and 21.
    name: 'wall', scene: 'wall', options: { strength: 20 }, first: 0, ticks: 130, pace: [[0, 0.8], [8, 0.8], [15, 0.15], [32, 0.15], [60, 1]],
    camera: [{ target: [0, 1.5, -1], distance: 16.5, yaw: 2.6, pitch: 0.16 }, { target: [0, 1.3, -1.5], distance: 15.5, yaw: 2.4, pitch: 0.2 }],
    size: [640, 400], fps: 25, quality: 0.6,
  },
  {
    // The trebuchet lets go, and the stone brings down the crate of balls.
    name: 'contraption', scene: 'contraption', first: 1600, ticks: 260,
    camera: [{ target: [0.5, 2.6, 0], distance: 15, yaw: 0.3, pitch: 0.16 }, { at: 0.5, target: [-1.5, 2.8, 0], distance: 12, yaw: 0.2, pitch: 0.18 }, { target: [-2, 2.4, 0], distance: 11, yaw: 0.25, pitch: 0.2 }],
    size: [640, 400], fps: 25, quality: 0.6,
  },
  {
    // 157 ticks are one turn of the crank.
    name: 'walker', scene: 'walker', first: 90, ticks: 157, follow: true,
    camera: [{ target: [0, 1.6, 0.5], distance: 11, yaw: 1.15, pitch: 0.14 }, { target: [0, 1.6, 0.5], distance: 11, yaw: 0.85, pitch: 0.16 }],
    size: [640, 400], fps: 25, quality: 0.6,
  },
  {
    name: 'pile', scene: 'pile', options: { count: 6000 }, first: 0, ticks: 170, pace: [[0, 1], [14, 1], [24, 0.4], [50, 0.4], [80, 1]],
    size: [640, 400], fps: 25, quality: 0.6,
  },
];

/** Sides of the rendered picture for every side of the film: each of its pixels is the mean of four. */
const OVERSIZE = 2;

/** @param {Common & (SceneLoop | PageLoop)} loop */
const draftOf = (loop) => ({ ...loop, size: /** @type {[number, number]} */ (loop.size.map((n) => 2 * Math.round(n / 4))), fps: loop.fps / 3 });

/** @returns {{ count: number, pictures: AsyncGenerator<string> }} */
function shoot(browser, address, /** @type {Common & (SceneLoop | PageLoop)} */ loop, oversize) {
  const { fps, size } = loop;
  if ('page' in loop) {
    const count = Math.max(1, Math.round(loop.seconds * fps)), pixelRatio = Math.max(1, (oversize * size[0]) / loop.window[0]);
    return { count, pictures: filmPage(browser, `${address}#${loop.page}`, { ...loop, count, pixelRatio }) };
  }
  // Every scene takes the usual 60 ticks a second unless the loop says otherwise.
  const when = moments({ ...loop, rate: 1 / (loop.params?.dt ?? 1 / 60) });
  return { count: when.length, pictures: filmScene(browser, address, { ...loop, pixelRatio: oversize, moments: when }) };
}

/** Says how far it is, for those who watch. */
async function* counted(name, pictures, count) {
  let i = 0;
  for await (const picture of pictures) {
    if (process.stderr.isTTY) process.stderr.write(`\r${name}: ${++i} of ${count} ${i === count ? '\n' : ''}`);
    yield picture;
  }
}

const words = process.argv.slice(2), draft = words.includes('--draft'), names = words.filter((w) => !w.startsWith('--'));
const unknown = [...words.filter((w) => w.startsWith('--') && w !== '--draft'), ...names.filter((n) => !LOOPS.some((l) => l.name === n))];
if (unknown.length > 0) throw new Error(`What is ${unknown.join(', ')}? There are ${LOOPS.map((l) => l.name).join(', ')}, and --draft.`);
const directory = new URL(draft ? '../test-results/loops/' : '../docs/images/loops/', import.meta.url);
await mkdir(directory, { recursive: true });

await withBrowser(async (browser, address) => {
  for (const entry of LOOPS) {
    if (names.length > 0 && !names.includes(entry.name)) continue;
    const start = Date.now(), loop = draft ? draftOf(entry) : entry;
    const { count, pictures } = shoot(browser, address, loop, draft ? 1 : OVERSIZE);
    const { file, stored } = await develop(browser, counted(loop.name, pictures, count), { ...loop, count });
    const to = new URL(`${loop.name}.webp`, directory);
    await writeFile(to, file);
    console.log(`${loop.name}: ${count} frames, ${file.length} bytes, ${(count / loop.fps).toFixed(1)} s of film in ${((Date.now() - start) / 1000).toFixed(0)} s, ${Math.round(100 * stored)} % of the pixels stored, ${fileURLToPath(to)}`);
  }
});
