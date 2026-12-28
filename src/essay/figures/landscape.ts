// Figure 2: one time step as the way to the lowest point of a landscape.
import type { Pen, Point } from '../ink.ts';
import type { Drag, Figure, Stage } from '../stage.ts';
import { contour, cost, descend, type Landscape } from '../landscape.ts';

const WIDE = [-2.05, 2.05, -1.75, 0.62] as const;
/** For a phone. */
const TALL = [-1.42, 1.42, -1.78, 0.72] as const;
/** A step long enough to be seen. */
const H = 0.2;
const MASS = 1, GRAVITY = 9.81;
/** Pixels between the points of the grid. */
const CELL = 6;
/** Sixtieths of a second that the ball takes down the slope, and that it then rests. */
const SLIDE = 24, REST = 16;

export function landscape(s: Stage): Figure {
  let view: readonly [number, number, number, number] = WIDE;
  let k = 100;
  /** The ball now, before the step. */
  let at: Point, v: Point;
  let land: Landscape;
  let way: [number, number][] = [];
  let time = Infinity;
  let running = false;

  const aim = (y: Point): void => {
    land = { inertia: MASS / (H * H), y, length: 1, k };
    way = descend(land, y);
    relief = null;
  };
  const inertial = (): Point => [at[0] + H * v[0], at[1] + H * v[1] - H * H * GRAVITY];
  const begin = (): void => {
    at = [-0.92, -0.42];
    v = [3.4, 0.9];
    aim(inertial());
    time = Infinity;
  };
  const take = (): void => {
    const low = way.at(-1)!;
    v = [(low[0] - at[0]) / H, (low[1] - at[1]) / H];
    at = low;
    aim(inertial());
    time = 0;
  };
  let relief: { image: HTMLCanvasElement; lines: number[]; key: string } | null = null;

  s.bind('spring', (x) => {
    k = 10 ** x;
    s.show('spring', `${k < 10 ? k.toFixed(1) : Math.round(k).toLocaleString('en-US')} N/m`);
    if (land) aim(land.y);
  });
  begin();
  const setRunning = (on: boolean): void => {
    running = on;
    s.rename('run', on ? 'Stop' : 'Run');
  };
  s.press('step', () => {
    setRunning(false);
    take();
  });
  s.press('run', () => {
    setRunning(!running);
    if (running) take();
  });
  s.press('again', () => {
    setRunning(false);
    begin();
  });

  function survey(p: Pen): NonNullable<typeof relief> {
    const key = `${p.width}x${p.height}${p.inks.ink}`;
    if (relief?.key === key) return relief;
    const columns = Math.ceil(p.width / CELL) + 1, rows = Math.ceil(p.height / CELL) + 1;
    const values = new Float32Array(columns * rows);
    for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) values[j * columns + i] = cost(land, ...p.world(i * CELL, j * CELL));
    const low = cost(land, ...way.at(-1)!);
    const lines: number[] = [];
    // Even paces near the bottom, longer ones on the steep walls, where the lines would run together.
    for (let n = 1, level = 0; n <= 26; n++) {
      level += n <= 12 ? 0.5 * n : level * 0.28;
      lines.push(...contour(values, columns, low + level));
    }
    const image = document.createElement('canvas');
    image.width = columns;
    image.height = rows;
    const c = image.getContext('2d')!, data = c.createImageData(columns, rows);
    const ink = [1, 3, 5].map((i) => parseInt(p.inks.ink.slice(i, i + 2), 16));
    values.forEach((value, i) => {
      const high = (value - low) / (value - low + 30);
      data.data.set([ink[0]!, ink[1]!, ink[2]!, 44 * high], 4 * i);
    });
    c.putImageData(data, 0, 0);
    return (relief = { image, lines, key });
  }

  return {
    tick() {
      time++;
      if (time >= SLIDE + REST && running) take();
      return running || time < SLIDE + REST;
    },
    take(x, y, reach): Drag | null {
      const near = Math.hypot(x - land.y[0], y - land.y[1]);
      if (near > reach * 1.4) return null;
      return {
        move(mx, my) {
          setRunning(false);
          time = Infinity;
          aim([Math.min(view[1], Math.max(view[0], mx)), Math.min(view[3], Math.max(view[2], my))]);
        },
        end: () => undefined,
      };
    },
    spots: () => [land.y],
    draw(p) {
      p.frame((view = p.width < 600 ? TALL : WIDE));
      const { ctx, inks } = p;
      const { image, lines } = survey(p);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(image, -CELL / 2, -CELL / 2, image.width * CELL, image.height * CELL);
      ctx.beginPath();
      for (let i = 0; i < lines.length; i += 4) {
        ctx.moveTo(lines[i]! * CELL, lines[i + 1]! * CELL);
        ctx.lineTo(lines[i + 2]! * CELL, lines[i + 3]! * CELL);
      }
      ctx.strokeStyle = inks.soft;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.globalAlpha = 1;

      const px = ([x, y]: Point): Point => [p.x(x), p.y(y)];
      const y = px(land.y), start = px(at), low = px(way.at(-1)!);
      // How far down the slope the ball is; before that, it has gone where inertia takes it.
      const part = Math.min(1, Math.max(0, time / SLIDE)), along = part * part * (3 - 2 * part) * Math.min(way.length - 1, 14);
      const i = Math.floor(along), a = way[i]!, b = way[Math.min(i + 1, way.length - 1)]!;
      const ball = part >= 1 ? low : px([a[0] + (along - i) * (b[0] - a[0]), a[1] + (along - i) * (b[1] - a[1])]);

      p.coil(px([0, 0]), ball, 11, 5, inks.ink, 1.4);
      p.circle(...px([0, 0]), 4, inks.ink);
      p.line([start, y], inks.soft, 1.5, [5, 5]);
      p.line(way.map(px), inks.accent, 2);
      p.circle(...start, 7, inks.page, inks.soft, 1.5);
      p.handle(...y);
      p.circle(...ball, 9, inks.ink);

      // Labels go to the side that has room.
      const label = (text: string, at: Point, gap: number, below: boolean): void => {
        const right = at[0] < p.width - 175;
        p.text(text, at[0] + (right ? gap : -gap), at[1] + (below ? 20 : 5), { align: right ? 'left' : 'right' });
      };
      const close = Math.hypot(y[0] - low[0], y[1] - low[1]) < 26;
      if (Math.hypot(start[0] - ball[0], start[1] - ball[1]) > 26) p.text('the ball now', start[0] - 12, start[1] - 12, { align: start[0] < 110 ? 'left' : 'right', color: inks.soft });
      label('y, carried on by momentum', y, 16, y[1] > ball[1] || close);
      if (part >= 1) p.text('the lowest point', ball[0] + (ball[0] < p.width - 130 ? 14 : -14), ball[1] + (y[1] > ball[1] ? -10 : 22), { align: ball[0] < p.width - 130 ? 'left' : 'right', bold: true });
    },
  };
}
