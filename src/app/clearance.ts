// Which part of the window a scene is shown in: clear of the panels one works in, and of the captions in the corners if there is room.
import { DESIGN_ASPECT, type Insets } from './camera.ts';

export interface Rect { left: number; top: number; right: number; bottom: number }

/** A panel at least this wide, as a share of the window, takes a strip above or below the scene. A narrower one takes a column. */
const ACROSS = 0.6;
/** Panels that would leave the scene less than this share of the window's width lie on top of it instead. */
const USEFUL = 0.3;
/** Scenes leave about this share of their frame empty at the side. */
const MARGIN = 0.1;
/** A scene gives way to the notes until it has this share of its size, and this share of the window's width. */
const SMALLEST = 0.8, ROOMY = 0.7;

const isAcross = (r: Rect, width: number): boolean => r.right - r.left > ACROSS * width;

/** `work`: panels to stay clear of, the most important first. `notes`: text and readouts along the left edge. All in CSS pixels. */
export function sceneInsets(port: { width: number; height: number }, work: readonly Rect[], notes: readonly Rect[]): Insets {
  const { width, height } = port;
  let left = 0, top = 0, right = 0, bottom = 0;
  for (const r of [...work, ...notes.filter((n) => isAcross(n, width))]) {
    if (isAcross(r, width)) {
      if (r.top + r.bottom > height) bottom = Math.max(bottom, height - r.top);
      else top = Math.max(top, r.bottom);
    } else {
      const onRight = r.left + r.right > width;
      const l = onRight ? left : Math.max(left, r.right), rest = onRight ? Math.max(right, width - r.left) : right;
      if (width - l - rest >= USEFUL * width) [left, right] = [l, rest];
    }
  }
  // Room to spare is shared by both sides, or most of it goes to the side with the notes.
  const frame = Math.min(width - left - right, DESIGN_ASPECT * height);
  const spare = width - left - right - frame;
  const column = Math.max(0, ...notes.filter((n) => !isAcross(n, width)).map((n) => n.right)) - left - MARGIN * frame;
  // Without enough of that the scene rather gets a little smaller than have the notes printed over it.
  const give = Math.max(0, Math.min(frame * (1 - SMALLEST), width - left - right - spare - ROOMY * width));
  const shift = Math.max(spare / 2, Math.min(column, Math.max(0.75 * spare, give > 0 ? spare + give : 0)));
  return { left: left + shift, top, right: right + Math.max(0, spare - shift), bottom };
}

/** A sheet that is pulled up beyond this share of the window lies over the scene. Making room for all of it would leave a stamp. */
const HIGHEST = 1 / 3;

/** Reads the panels off the page. */
export function measureInsets(port: { width: number; height: number }): Insets {
  const boxes = (selector: string): Rect[] => [...document.querySelectorAll(selector)].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
  const [dock] = boxes('.transport');
  // On small screens the dock spans the window and what opens above it is a sheet. Elsewhere that is a slip for a moment.
  const spans = dock !== undefined && dock.right - dock.left > 0.9 * port.width;
  const panels = [...boxes('.browser'), ...boxes('.inspector.is-open'), ...(spans ? boxes('.tool-slip') : []), ...boxes('.instruments.is-open')];
  const work = panels.map(({ left, top, right, bottom }) => ({ left, right, bottom, top: isAcross({ left, top, right, bottom }, port.width) ? Math.max(top, HIGHEST * port.height) : top }));
  const insets = sceneInsets(port, work, boxes('.masthead, .instruments:not(.is-open)'));
  return dock ? { ...insets, bottom: Math.max(insets.bottom, port.height - dock.top) } : insets;
}
