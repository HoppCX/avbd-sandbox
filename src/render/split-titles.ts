// The names of the two sides as a picture, for films and stills: there the page and its text are missing. Set like .compare-side in
// src/ui/styles/compare.css.

/** "**AVBD**, 20 iterations", and what stands under it. */
export interface SplitTitle { method: string; detail: string; lines: readonly string[] }
export interface SplitTitles {
  sides: readonly [SplitTitle, SplitTitle];
  /** CSS pixels from the top edge to the titles. */
  top: number;
  /** CSS pixels from the left edge to the point between the two. */
  middle: number;
  /** CSS pixels that a title may be wide. */
  room: number;
  /** CSS colours of the names, of the lines under them, and of the halo. */
  ink: string;
  faint: string;
  paper: string;
}

const SERIF = "'Libertinus Serif', 'Palatino Linotype', serif", SANS = "'Libertinus Sans', Optima, sans-serif";
/** CSS pixels: from the line to the text, height of the name and of a line under it, and further down the halo of paper around the type. */
const GAP = 14, NAME = 25, LINE = 19;
export const HALO = 5;

/** Both titles, back to back around the middle of the picture. */
export function drawTitles({ sides, room, ink, faint, paper }: SplitTitles, density: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const height = NAME + LINE * Math.max(...sides.map((s) => s.lines.length)) + 2 * HALO;
  canvas.width = 2 * Math.ceil((room + GAP + HALO) * density);
  canvas.height = Math.ceil(height * density);
  const c = canvas.getContext('2d')!;
  c.scale(density, density);
  c.textBaseline = 'alphabetic';
  c.lineJoin = 'round';
  c.strokeStyle = paper;
  c.lineWidth = 2 * HALO - 4;
  const middle = canvas.width / 2 / density;
  sides.forEach((side, i) => {
    const runs = [
      { y: HALO + 17, color: ink, parts: [{ text: side.method, font: `${side.method === 'AVBD' ? 700 : 400} 17px ${SERIF}` }, { text: `, ${side.detail}`, font: `italic 400 17px ${SERIF}` }] },
      ...side.lines.map((text, k) => ({ y: HALO + NAME + 14 + k * LINE, color: faint, parts: [{ text, font: `400 14px ${SANS}` }] })),
    ];
    for (const { y, color, parts } of runs) {
      const widths = parts.map((p) => { c.font = p.font; return c.measureText(p.text).width; });
      const start = i === 0 ? middle - GAP - widths.reduce((a, b) => a + b, 0) : middle + GAP;
      c.fillStyle = color;
      // The halo first, so that no letter is covered by that of its neighbour.
      for (const paint of ['strokeText', 'fillText'] as const) {
        let x = start;
        parts.forEach((p, k) => {
          c.font = p.font;
          c[paint](p.text, x, y);
          x += widths[k]!;
        });
      }
    }
  });
  return canvas;
}
