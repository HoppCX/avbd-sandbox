import { expect, it } from 'vitest';
import { BENCH_CASES, benchText, browserName, type BenchReport } from '../../src/app/bench.ts';
import { SCENES } from '../../src/scene/catalog.ts';

it('times scenes that exist, at sizes they allow', () => {
  for (const { scene, options = {} } of BENCH_CASES) {
    const def = SCENES.find((s) => s.id === scene);
    expect(def, scene).toBeDefined();
    for (const [id, value] of Object.entries(options)) {
      const option = def!.options!.find((o) => o.id === id)!;
      expect(value).toBeGreaterThanOrEqual(option.min);
      expect(value).toBeLessThanOrEqual(option.max);
    }
  }
});

it('names the browser and the system, and nothing else', () => {
  const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
  expect(browserName(chrome)).toBe('Chrome 143 on Windows');
  expect(browserName(`${chrome} Edg/143.0.0.0`)).toBe('Edge 143 on Windows');
  expect(browserName('Mozilla/5.0 (X11; Linux x86_64; rv:147.0) Gecko/20100101 Firefox/147.0')).toBe('Firefox 147 on Linux');
  expect(browserName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15')).toBe('Safari 26.1 on macOS');
  expect(browserName('something')).toBe('Unknown browser');
});

it('copies as columns, whatever is missing', () => {
  const report: BenchReport = {
    gpu: 'A card', browser: 'A browser', canvas: '1 \u00d7 1', running: null, progress: 1, doubt: null,
    rows: [
      { scene: 'wall', title: 'Wall', bodies: 813, contacts: 9000, phases: { primal: 0.5, dual: 0.25 }, tick: 1.5, tickIndirect: 2.25, record: 0.2, picture: 3, fps: 212.4 },
      { scene: 'pile', title: 'Pile', bodies: 30_000, contacts: 400_000, phases: null, tick: 12.34, tickIndirect: 12, record: 0.2, picture: null, fps: 70 },
      { scene: 'piles', title: 'Piles', skipped: 'too much' },
    ],
  };
  const lines = benchText(report).split('\n'), head = lines.findIndex((l) => l.startsWith('scene'));
  const [names, wall, pile, piles] = lines.slice(head) as [string, string, string, string];
  expect(names.split(/ +/)).toHaveLength(wall.split(/ +/).length);
  expect(wall).toMatch(/^wall +813 .*0\.75 +1\.50 +2\.25 +0\.20 +3\.00 +212$/);
  expect(pile).toMatch(/ - +12\.3 +12\.0 +0\.20 +- +70$/);
  expect(piles).toContain('(too much)');
  for (const name of ['tick', 'fps']) expect(names.indexOf(name) + name.length).toBe(name === 'fps' ? wall.length : wall.indexOf('1.50') + 4);
});
