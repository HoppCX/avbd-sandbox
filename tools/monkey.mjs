// A monkey at the controls: it clicks, drags, types, changes scenes and settings while others are still loading, resizes the window and pauses,
// all at random but from a seed. Now and then it lets go, and then the application has to be alive, free of errors, and its bodies somewhere.
//   node tools/monkey.mjs [seed] [seconds] [directory for the picture of a failure]
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { withApp } from './browser.mjs';

const [seed = '1', seconds = '120', dir = ''] = process.argv.slice(2);

// mulberry32
let state = Number(seed) >>> 0;
const random = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const between = (a, b) => a + (b - a) * random();
const any = (list) => list[Math.floor(random() * list.length)];
const round = (x) => Math.round(x * 1000) / 1000;

const KEYS = [...'kkk....rrgtsbxlimvnch?', ' ', 'Escape', 'Escape', 'Delete', 'Tab', 'Enter', 'ArrowLeft', 'ArrowUp', 'w', 'a', 'd', 'f', ',', '/', 'u', 'z', 'Home', 'End'];
const SIZES = [[1280, 800], [1000, 620], [820, 1180], [390, 844], [844, 390], [320, 568], [1600, 900]];
/** Larger scenes take a computer without a graphics card too long to be of use here. */
const MOST_BODIES = 1500;
/** Between two looks at whether everything is well. */
const STRETCH = 12;
/** No answer for this long (ms) counts as hung. */
const PATIENCE = 180_000;

await withApp({ width: 1000, height: 620, renderScale: 0.5 }, async (open) => {
  let page = await open('scene=cards');
  const catalog = await page.evaluate(() => window.__avbd.state.catalog.value.map((d) => ({ id: d.id, options: (d.options ?? []).map(({ id, min, max, value }) => ({ id, min, max, value })) })));
  const done = [];
  const size = () => page.viewportSize();
  const spot = () => [Math.round(random() * (size().width - 1)), Math.round(random() * (size().height - 1))];

  /** A link to a scene with options of its own, small enough to be handled here. */
  const link = () => {
    const def = any(catalog);
    const options = def.options.map((o) => {
      const value = o.id === 'count' ? Math.min(MOST_BODIES, o.max) : random() < 0.3 ? between(o.min, o.value) : o.value;
      return `o.${o.id}=${round(Math.max(o.min, value))}`;
    });
    return [`scene=${def.id}`, ...options].join('&');
  };

  /** What the monkey can do: how often, and how. Each returns what to write down. */
  const tricks = [
    [6, async () => { const key = any(KEYS); await page.keyboard.press(key); return `key ${key}`; }],
    [4, async () => { const [x, y] = spot(); await page.mouse.click(x, y); return `click ${x},${y}`; }],
    [1, async () => { const [x, y] = spot(); await page.mouse.dblclick(x, y); return `double click ${x},${y}`; }],
    [5, async () => {
      const [x, y] = spot(), [u, v] = spot(), button = any(/** @type {const} */ (['left', 'left', 'left', 'right', 'middle']));
      await page.mouse.move(x, y);
      await page.mouse.down({ button });
      await page.mouse.move(u, v, { steps: 1 + Math.floor(random() * 6) });
      if (random() < 0.3) await page.waitForTimeout(between(50, 500));
      await page.mouse.up({ button });
      return `drag ${button} ${x},${y} to ${u},${v}`;
    }],
    [2, async () => { const by = Math.round(between(-600, 600)); await page.mouse.move(...spot()); await page.mouse.wheel(0, by); return `wheel ${by}`; }],
    // Whatever controls there are, whoever put them there.
    [9, async () => {
      const controls = await page.evaluate(() => [...document.querySelectorAll('button, input, select, summary, [role=button], [role=tab], [role=option], [role=radio], [role=slider]')].flatMap((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        if (width < 2 || height < 2 || x < 0 || y < 0 || x + width > innerWidth || y + height > innerHeight || /** @type {HTMLButtonElement} */ (el).disabled) return [];
        return [{ x, y, width, height, what: `${el.localName} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"` }];
      }));
      if (controls.length === 0) return 'no control in sight';
      const { x, y, width, height, what } = any(controls);
      await page.mouse.click(x + width * between(0.05, 0.95), y + height / 2);
      return `press ${what}`;
    }],
    [2, async () => { const to = link(); await page.evaluate((hash) => { location.hash = hash; }, to); return `go to ${to}`; }],
    [1, async () => {
      const first = link(), second = link();
      await page.evaluate((hash) => { location.hash = hash; }, first);
      await page.waitForTimeout(between(0, 400));
      await page.evaluate((hash) => { location.hash = hash; }, second);
      return `go to ${first}, and at once to ${second}`;
    }],
    [2, async () => {
      const share = random(), pick = random();
      const what = await page.evaluate(([share, pick, most]) => {
        const { actions, state } = window.__avbd, options = state.scene.value?.options ?? [], o = options[Math.floor(pick * options.length)];
        if (!o) return 'nothing';
        const value = Math.min(o.id === 'count' ? most : Infinity, o.min + share * (o.value - o.min));
        actions.setOption(o.id, value);
        return `${o.id} = ${value}`;
      }, [share, pick, MOST_BODIES]);
      return `option ${what}`;
    }],
    [1, async () => { const [width, height] = any(SIZES); await page.setViewportSize({ width, height }); return `window ${width}x${height}`; }],
    [2, async () => { const ms = Math.round(between(20, 1500)); await page.waitForTimeout(ms); return `wait ${ms} ms`; }],
    [0.3, async () => { await page.reload(); await page.waitForFunction(() => window.__avbd, undefined, { timeout: PATIENCE }); return 'reload'; }],
  ];
  const weight = tricks.reduce((sum, [w]) => sum + /** @type {number} */ (w), 0);

  /** Lets everything come to rest and looks at it. Returns what is wrong. */
  const examine = async () => {
    const found = await page.evaluate(async (patience) => {
      const { app, state, errors } = window.__avbd;
      const wrong = [...errors];
      const until = async (what, test) => {
        const end = performance.now() + patience;
        while (!test()) {
          if (state.status.value.kind === 'failed' || state.status.value.kind === 'unsupported') return void wrong.push(`${state.status.value.kind}: ${state.status.value.reason}`);
          if (performance.now() > end) return void wrong.push(`waited in vain for ${what}`);
          await new Promise((r) => setTimeout(r, 50));
        }
      };
      await until('the scene to run', () => app.running && !state.loading.value);
      if (wrong.length > 0) return wrong;
      const world = /** @type {any} */ (app.world);
      const states = world.run ? [world.client.poses] : Object.values(await world.readState());
      if (app.world !== world) return wrong; // replaced meanwhile
      if (!states.every((a) => a.every(Number.isFinite))) wrong.push(`bodies of ${state.scene.value?.id} are nowhere, with ${JSON.stringify(state.params.value)}`);
      for (const [name, value] of Object.entries(world.stats)) if (typeof value === 'number' && !Number.isFinite(value)) wrong.push(`${name} is ${value}`);
      if (document.documentElement.scrollWidth > innerWidth + 1) wrong.push(`the page is ${document.documentElement.scrollWidth} px wide in a window of ${innerWidth}`);
      const canvas = /** @type {HTMLCanvasElement} */ (document.querySelector('#view'));
      if (canvas.width < 2 || canvas.height < 2) wrong.push(`the canvas is ${canvas.width}x${canvas.height}`);
      return wrong;
    }, PATIENCE);
    return [...page.problems.splice(0), ...found];
  };

  const end = Date.now() + Number(seconds) * 1000;
  let count = 0;
  while (Date.now() < end) {
    let wrong = [];
    try {
      for (let i = 0; i < STRETCH; i++) {
        let at = random() * weight;
        const [, trick] = tricks.find(([w]) => (at -= /** @type {number} */ (w)) < 0) ?? tricks[0];
        done.push(await /** @type {() => Promise<string>} */ (trick)());
        count++;
        if (page.problems.length > 0) break;
        // A click may have led to the article or to another scene; the old page is then taken down under the question.
        const here = await page.evaluate(() => document.querySelector('#view') !== null).catch(() => null);
        if (here) continue;
        await page.waitForLoadState();
        if (here === null && await page.evaluate(() => document.querySelector('#view') !== null)) continue;
        await page.goBack();
        await page.waitForFunction(() => window.__avbd, undefined, { timeout: PATIENCE });
        done.push('back from another page');
      }
      wrong = await examine();
    } catch (e) {
      wrong = [...page.problems, String(e)];
    }
    if (wrong.length === 0) continue;
    console.log(`Seed ${seed}, after ${count} actions, in ${await page.evaluate(() => location.hash).catch(() => 'a page that does not answer')}:`);
    for (const w of new Set(wrong)) console.log(`  ${w}`);
    console.log(`The last things done:\n  ${done.slice(-2 * STRETCH).join('\n  ')}`);
    if (dir) {
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: join(dir, `monkey-${seed}.png`), timeout: 30_000 }).catch(() => {});
    }
    throw new Error('The monkey broke it.');
  }
  console.log(`ok  seed ${seed}: ${count} actions`);
});
