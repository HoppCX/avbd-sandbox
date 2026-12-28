// The drawing hand of all figures: ink on paper, hatching for what is heavy or fixed, one accent colour for what can be moved.
import type { Body } from './solver.ts';

export interface Inks {
  page: string;
  slip: string;
  ink: string;
  soft: string;
  faint: string;
  accent: string;
  /** For bodies that are solved together. */
  colors: readonly string[];
}

/** The colours of the stylesheet, as they are at the moment. */
export function readInks(): Inks {
  const css = getComputedStyle(document.documentElement);
  const get = (name: string): string => css.getPropertyValue(name).trim();
  return {
    page: get('--page'), slip: get('--slip'), ink: get('--ink'), soft: get('--ink-2'), faint: get('--rule-strong'), accent: get('--accent'),
    colors: [1, 2, 3, 4, 5].map((i) => get(`--c${i}`)),
  };
}

export type Point = readonly [number, number];

export interface LabelStyle {
  color?: string;
  align?: CanvasTextAlign;
  /** Italic serif, for the symbols of the formulas. */
  symbol?: boolean;
  bold?: boolean;
  size?: number;
  /** Leaves a rim of paper around the letters. */
  rim?: boolean;
}

/** A canvas with a map from metres (y up) to pixels. */
export class Pen {
  scale = 1;
  private ox = 0;
  private oy = 0;
  readonly ctx: CanvasRenderingContext2D;
  readonly width: number;
  readonly height: number;
  readonly inks: Inks;

  constructor(ctx: CanvasRenderingContext2D, width: number, height: number, inks: Inks) {
    this.ctx = ctx;
    this.width = width;
    this.height = height;
    this.inks = inks;
  }

  /** Fits the rectangle x0..x1, y0..y1 of the world into the given part of the canvas; `anchor` 1 lets it stand on the lower edge, 0 hang from the upper one. */
  frame([x0, x1, y0, y1]: readonly [number, number, number, number], left = 0, right = this.width, anchor = 0.5): void {
    this.scale = Math.min((right - left) / (x1 - x0), this.height / (y1 - y0));
    this.ox = (left + right) / 2 - ((x0 + x1) / 2) * this.scale;
    this.oy = this.height - (this.height - (y1 - y0) * this.scale) * (1 - anchor) + y0 * this.scale;
  }

  x(x: number): number { return this.ox + x * this.scale; }
  y(y: number): number { return this.oy - y * this.scale; }
  world(px: number, py: number): [number, number] { return [(px - this.ox) / this.scale, (this.oy - py) / this.scale]; }

  line(points: readonly Point[], color = this.inks.ink, width = 1.5, dash: readonly number[] = []): void {
    const { ctx } = this;
    ctx.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.setLineDash([...dash]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  circle(x: number, y: number, r: number, fill: string | null, stroke: string | null = null, width = 1.5, dash: readonly number[] = []): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0, r), 0, 2 * Math.PI);
    this.finish(fill, stroke, width, dash);
  }

  /** Fills and strokes the current path. */
  finish(fill: string | null, stroke: string | null, width = 1.5, dash: readonly number[] = []): void {
    const { ctx } = this;
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (!stroke) return;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.setLineDash([...dash]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  arrow(from: Point, to: Point, color = this.inks.ink, width = 2): void {
    const dx = to[0] - from[0], dy = to[1] - from[1], d = Math.hypot(dx, dy);
    if (d < 3) return;
    const ux = dx / d, uy = dy / d, head = Math.min(10, d * 0.6), half = head * 0.42;
    const neck: Point = [to[0] - ux * head * 0.8, to[1] - uy * head * 0.8];
    this.line([from, neck], color, width);
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(to[0], to[1]);
    ctx.lineTo(to[0] - ux * head - uy * half, to[1] - uy * head + ux * half);
    ctx.lineTo(neck[0], neck[1]);
    ctx.lineTo(to[0] - ux * head + uy * half, to[1] - uy * head - ux * half);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }

  /** A coil between two points. The number of turns is that of the spring, whatever its length. */
  coil(a: Point, b: Point, turns: number, radius: number, color = this.inks.ink, width = 1.5): void {
    const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
    const lead = Math.min(10, d * 0.12), n = turns * 14;
    const points: Point[] = [a];
    for (let i = 0; i <= n; i++) {
      const t = (i / n) * turns * 2 * Math.PI, s = lead + (d - 2 * lead) * (i / n), side = radius * Math.sin(t);
      points.push([a[0] + ux * s - uy * side, a[1] + uy * s + ux * side]);
    }
    points.push(b);
    this.line(points, color, width);
  }

  /** Slanted hairlines inside the current path, as an engraver shades iron or a cut through the ground. */
  hatch(color = this.inks.soft, gap = 5, width = 0.8, angle = -Math.PI / 4): void {
    const { ctx } = this;
    ctx.save();
    ctx.clip();
    const reach = Math.hypot(this.width, this.height), c = Math.cos(angle), s = Math.sin(angle);
    ctx.beginPath();
    // Lines of one family through a fixed origin, so that the hatching of neighbours runs through.
    for (let o = -reach; o < reach; o += gap) {
      ctx.moveTo(this.width / 2 - s * o - c * reach, this.height / 2 + c * o - s * reach);
      ctx.lineTo(this.width / 2 - s * o + c * reach, this.height / 2 + c * o + s * reach);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.restore();
  }

  /** Outline of a body as the current path. */
  outline(b: Body): void {
    const { ctx, scale } = this;
    ctx.save();
    ctx.translate(this.x(b.q[0]), this.y(b.q[1]));
    ctx.rotate(-b.q[2]);
    ctx.beginPath();
    if (b.shape.kind === 'disc') ctx.arc(0, 0, b.shape.r * scale, 0, 2 * Math.PI);
    else ctx.rect(-b.shape.hw * scale, -b.shape.hh * scale, 2 * b.shape.hw * scale, 2 * b.shape.hh * scale);
    ctx.restore();
  }

  body(b: Body, look: { fill?: string; stroke?: string; hatch?: number | false } = {}): void {
    this.outline(b);
    this.finish(look.fill ?? this.inks.slip, null);
    if (look.hatch) this.hatch(this.inks.soft, look.hatch);
    this.outline(b);
    this.finish(null, look.stroke ?? this.inks.ink);
  }

  /** The floor: a line with short strokes below it. */
  ground(x0: number, x1: number, y: number): void {
    this.line([[x0, y], [x1, y]]);
    for (let x = x0 + 9; x < x1; x += 9) this.line([[x, y + 1], [x - 6, y + 7]], this.inks.faint, 1);
  }

  /** Links of a chain, seen by turns from the front and from the side. */
  chain(points: readonly Point[], width = 7): void {
    const { ctx, inks } = this;
    for (let i = 1; i < points.length; i++) {
      const [x0, y0] = points[i - 1]!, [x1, y1] = points[i]!;
      const d = Math.hypot(x1 - x0, y1 - y0);
      ctx.save();
      ctx.translate((x0 + x1) / 2, (y0 + y1) / 2);
      ctx.rotate(Math.atan2(y1 - y0, x1 - x0));
      const half = d / 2 + 2;
      ctx.beginPath();
      if (i % 2 === 1) ctx.roundRect(-half, -width / 2, 2 * half, width, width / 2);
      else {
        ctx.moveTo(-half + 1, 0);
        ctx.lineTo(half - 1, 0);
      }
      ctx.strokeStyle = inks.ink;
      ctx.lineCap = 'round';
      ctx.lineWidth = i % 2 === 1 ? 1.5 : 2.4;
      ctx.stroke();
      ctx.restore();
    }
  }

  /** The mark of something that can be dragged. */
  handle(x: number, y: number, r = 9): void {
    this.circle(x, y, r, this.inks.page, this.inks.accent, 2);
    this.circle(x, y, 2.5, this.inks.accent);
  }

  text(text: string, x: number, y: number, style: LabelStyle = {}): number {
    const { ctx, inks } = this;
    const size = style.size ?? (style.symbol ? 17 : 15);
    ctx.font = style.symbol ? `italic ${size}px "Libertinus Serif", serif` : `${style.bold ? '700 ' : ''}${size}px "Libertinus Sans", sans-serif`;
    ctx.textAlign = style.align ?? 'left';
    ctx.textBaseline = 'alphabetic';
    if (style.rim ?? true) {
      ctx.strokeStyle = inks.page;
      ctx.lineWidth = 4;
      ctx.lineJoin = 'round';
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = style.color ?? inks.ink;
    ctx.fillText(text, x, y);
    return ctx.measureText(text).width;
  }
}
