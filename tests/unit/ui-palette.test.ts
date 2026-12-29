import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { THEMES } from '../../src/render/theme.ts';
import { ACCENTS, PLOT_INKS, SERIES_COLORS } from '../../src/ui/palette.ts';

const css = readFileSync(new URL('../../src/ui/styles/tokens.css', import.meta.url), 'utf8');
/** Custom properties of the first rule with this selector. */
const tokens = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  return Object.fromEntries([...css.slice(start, css.indexOf('\n}', start)).matchAll(/(--[\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]));
};

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG 2 contrast ratio. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe.each([['day', ':root'], ['night', ":root[data-theme='night']"]] as const)('%s theme', (theme, selector) => {
  const t = tokens(selector);
  it('sets text at AA contrast on both surfaces', () => {
    for (const surface of ['--page', '--slip']) {
      for (const ink of ['--ink', '--ink-2', '--ink-3', '--accent']) expect(contrast(t[ink]!, t[surface]!), `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(t['--on-accent']!, t['--accent']!)).toBeGreaterThanOrEqual(4.5);
  });
  it('keeps plot lines visible', () => {
    for (const color of SERIES_COLORS) expect(contrast(color, t['--slip']!), color).toBeGreaterThanOrEqual(3);
  });
  it('draws the lines of controls strongly enough to be found', () => {
    for (const surface of ['--page', '--slip']) expect(contrast(t['--control']!, t[surface]!), surface).toBeGreaterThanOrEqual(3);
  });
  it('gives the tools in the scene the accent of the page', () => {
    expect(ACCENTS[theme].map((v) => Math.round(v * 255))).toEqual([1, 3, 5].map((i) => parseInt(t['--accent']!.slice(i, i + 2), 16)));
  });
  it('has the background and the accent of the 3D view', () => expect([t['--page'], t['--accent']]).toEqual([THEMES[theme].background, THEMES[theme].accent]));
  it('gives canvases the same inks as the stylesheet', () => {
    expect(PLOT_INKS[theme]).toEqual({ surface: t['--slip'], ink: t['--ink'], muted: t['--ink-2'], rule: t['--rule'] });
  });
});
