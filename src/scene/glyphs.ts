// Letters as outlines that can be built: each glyph is the track of a broad round pen, and what is asked of it is where a horizontal cut
// through it is solid. Heights run from 0 at the foot to 1 at the top, widths are in the same unit.
//
// A word is also a number, so that it can be the value of a scene option like any other: words of up to WORD_LENGTH signs are counted off in
// order of length, which stays below 2^53.

type Point = readonly [x: number, y: number];
interface Glyph { width: number; tracks: readonly (readonly Point[])[] }

/** Half the width of the pen. */
const PEN = 0.105;
const LOW = PEN;
const HIGH = 1 - PEN;
/** Strokes that end on the foot or the top line run past it, so that the cut there is flat. */
const DOWN = -0.2;
const UP = 1.2;
export const GAP = 0.15;
const SPACE = 0.5;

/** Part of an ellipse, from one angle to another in degrees, counted anticlockwise from the right. */
function arc(cx: number, cy: number, rx: number, ry: number, from: number, to: number): Point[] {
  const steps = 20;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)] as const;
  });
}

const stem = (x: number): Point[] => [[x, DOWN], [x, UP]];
const L = PEN;

const GLYPHS: Readonly<Record<string, Glyph>> = {
  A: { width: 0.92, tracks: [[[0.05, DOWN], [0.46, 1.09]], [[0.87, DOWN], [0.46, 1.09]], [[0.25, 0.3], [0.67, 0.3]]] },
  B: { width: 0.79, tracks: [stem(L), [[L, HIGH], ...arc(0.42, 0.715, 0.2, 0.18, 90, -90), [L, 0.535]], [[L, 0.535], ...arc(0.44, 0.32, 0.245, 0.215, 90, -90), [L, LOW]]] },
  C: { width: 0.82, tracks: [arc(0.47, 0.5, 0.365, 0.395, 48, 312)] },
  D: { width: 0.86, tracks: [stem(L), [[L, HIGH], ...arc(0.36, 0.5, 0.395, 0.395, 90, -90), [L, LOW]]] },
  E: { width: 0.7, tracks: [stem(L), [[L, HIGH], [0.6, HIGH]], [[L, 0.51], [0.54, 0.51]], [[L, LOW], [0.6, LOW]]] },
  F: { width: 0.68, tracks: [stem(L), [[L, HIGH], [0.58, HIGH]], [[L, 0.49], [0.52, 0.49]]] },
  G: { width: 0.88, tracks: [[...arc(0.47, 0.5, 0.365, 0.395, 48, 318), [0.76, 0.42], [0.52, 0.42]]] },
  H: { width: 0.82, tracks: [stem(L), stem(0.82 - L), [[L, 0.5], [0.82 - L, 0.5]]] },
  I: { width: 2 * L, tracks: [stem(L)] },
  J: { width: 0.62, tracks: [[[0.515, UP], ...arc(0.31, 0.31, 0.205, 0.205, 0, -160)]] },
  K: { width: 0.84, tracks: [stem(L), [[L, 0.3], [0.86, 1.2]], [[0.3, 0.56], [0.84, -0.2]]] },
  L: { width: 0.66, tracks: [stem(L), [[L, LOW], [0.56, LOW]]] },
  M: { width: 1.04, tracks: [stem(L), stem(1.04 - L), [[0.1, 1.02], [0.52, 0.28], [0.94, 1.02]]] },
  N: { width: 0.86, tracks: [stem(L), stem(0.86 - L), [[0.06, 1.09], [0.8, -0.09]]] },
  O: { width: 0.94, tracks: [arc(0.47, 0.5, 0.365, 0.395, 0, 360)] },
  P: { width: 0.76, tracks: [stem(L), [[L, HIGH], ...arc(0.42, 0.68, 0.235, 0.215, 90, -90), [L, 0.465]]] },
  Q: { width: 0.94, tracks: [arc(0.47, 0.5, 0.365, 0.395, 0, 360), [[0.52, 0.36], [0.92, -0.12]]] },
  R: { width: 0.82, tracks: [stem(L), [[L, HIGH], ...arc(0.43, 0.7, 0.225, 0.195, 90, -90), [L, 0.505]], [[0.4, 0.5], [0.8, -0.2]]] },
  S: { width: 0.74, tracks: [[...arc(0.37, 0.7, 0.255, 0.195, 28, 270), ...arc(0.37, 0.305, 0.265, 0.2, 90, -152)]] },
  T: { width: 0.8, tracks: [stem(0.4), [[0.1, HIGH], [0.7, HIGH]]] },
  U: { width: 0.84, tracks: [[[L, UP], ...arc(0.42, 0.415, 0.315, 0.31, 180, 360), [0.735, UP]]] },
  V: { width: 0.92, tracks: [[[0.05, UP], [0.46, -0.09], [0.87, UP]]] },
  W: { width: 1.3, tracks: [[[0.06, UP], [0.35, -0.09], [0.65, 0.98], [0.95, -0.09], [1.24, UP]]] },
  X: { width: 0.88, tracks: [[[0.01, DOWN], [0.87, UP]], [[0.87, DOWN], [0.01, UP]]] },
  Y: { width: 0.88, tracks: [[[0.44, DOWN], [0.44, 0.46], [0.0, UP]], [[0.44, 0.46], [0.88, UP]]] },
  Z: { width: 0.78, tracks: [[[0.1, HIGH], [0.66, HIGH], [0.12, LOW], [0.68, LOW]]] },
  0: { width: 0.78, tracks: [arc(0.39, 0.5, 0.285, 0.395, 0, 360)] },
  1: { width: 0.44, tracks: [[[0.3, DOWN], [0.3, 0.93], [0.09, 0.74]], [[0.3, UP], [0.3, 0.5]]] },
  2: { width: 0.74, tracks: [[...arc(0.36, 0.67, 0.255, 0.225, 165, -30), [0.13, LOW], [0.64, LOW]]] },
  3: { width: 0.74, tracks: [arc(0.34, 0.71, 0.235, 0.185, 150, -90), arc(0.34, 0.315, 0.27, 0.21, 90, -150)] },
  4: { width: 0.82, tracks: [[[0.6, DOWN], [0.6, 0.97], [0.12, 0.32], [0.72, 0.32]], [[0.6, UP], [0.6, 0.9]]] },
  5: { width: 0.74, tracks: [[[0.62, HIGH], [0.17, HIGH], [0.14, 0.55], ...arc(0.35, 0.345, 0.27, 0.24, 110, -150)]] },
  6: { width: 0.78, tracks: [arc(0.39, 0.34, 0.28, 0.235, 0, 360), [[0.62, 1.0], ...arc(0.55, 0.36, 0.44, 0.5, 118, 180)]] },
  7: { width: 0.74, tracks: [[[0.1, HIGH], [0.62, HIGH], [0.26, DOWN]]] },
  8: { width: 0.78, tracks: [arc(0.39, 0.71, 0.225, 0.185, 0, 360), arc(0.39, 0.315, 0.275, 0.21, 0, 360)] },
  9: { width: 0.78, tracks: [arc(0.39, 0.66, 0.28, 0.235, 0, 360), [[0.16, 0.0], ...arc(0.23, 0.64, 0.44, 0.5, -62, 0)]] },
  '!': { width: 0.34, tracks: [[[0.17, 0.42], [0.17, UP]], [[0.15, 0.07], [0.19, 0.07]]] },
  '\u2665': { width: 1.08, tracks: [] },
  ' ': { width: SPACE - 2 * GAP, tracks: [] },
};

/** Everything that can be written, in the order in which it counts. */
const SIGNS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 !\u2665';
export const WORD_LENGTH = 10;

const toSegment = (x: number, y: number, [ax, ay]: Point, [bx, by]: Point): number => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};

function solid(sign: string, x: number, y: number): boolean {
  if (sign === '\u2665') {
    // The implicit heart, (u^2 + v^2 - 1)^3 < u^2 v^3, cut off below so that it has something to stand on.
    const u = (x - 0.54) / 0.46, v = (y - 0.44) / 0.46;
    return (u * u + v * v - 1) ** 3 < u * u * v ** 3 || (y < 0.12 && Math.abs(x - 0.54) < 0.12);
  }
  // The exclamation mark narrows to its point instead of leaving a gap: the upper part has nothing else to stand on.
  if (sign === '!' && y > 0.14 && y < 0.42) return Math.abs(x - 0.17) < 0.05 + 0.055 * ((y - 0.14) / 0.28);
  const glyph = GLYPHS[sign]!;
  const pen = PEN;
  return glyph.tracks.some((track) => track.some((p, i) => i > 0 && toSegment(x, y, track[i - 1]!, p) < pen));
}

/** Where a word is solid at height y, as intervals from left to right that start at x = 0. */
export function slice(word: string, y: number): [number, number][] {
  const fine = 0.004;
  const out: [number, number][] = [];
  let left = 0;
  for (const sign of word) {
    const { width } = GLYPHS[sign]!;
    let from = -1;
    for (let k = 0; k <= Math.round(width / fine) + 1; k++) {
      const x = (k - 0.5) * fine;
      const inside = x < width && solid(sign, x, y);
      if (inside && from < 0) from = Math.max(0, x);
      else if (!inside && from >= 0) {
        out.push([left + from, left + x]);
        from = -1;
      }
    }
    left += width + GAP;
  }
  return out;
}

export const measure = (word: string): number => [...word].reduce((w, sign) => w + GLYPHS[sign]!.width + GAP, -GAP);

/** What of a text can be written: capitals, digits, blanks, "!" and a heart, for which "<3" and "*" stand too. */
export function writable(text: string): string {
  const signs = [...text.replaceAll('<3', '\u2665').replaceAll('*', '\u2665').normalize('NFD').toUpperCase()].filter((c) => SIGNS.includes(c));
  return signs.slice(0, WORD_LENGTH).join('');
}

/** Counts from 1 for "A". 0 is the empty word. */
export const wordToNumber = (word: string): number => [...writable(word)].reduce((n, c) => n * SIGNS.length + SIGNS.indexOf(c) + 1, 0);

export const LAST_WORD = wordToNumber(SIGNS.at(-1)!.repeat(WORD_LENGTH));

export function numberToWord(value: number): string {
  let n = Math.min(LAST_WORD, Math.max(0, Math.round(value)));
  let word = '';
  while (n > 0) {
    const digit = (n - 1) % SIGNS.length;
    word = SIGNS[digit]! + word;
    n = (n - 1 - digit) / SIGNS.length;
  }
  return word;
}
