// Pieces that several figures build their experiments from.
import type { Pen, Point } from '../ink.ts';
import { disc, grab, rod, wall, type Body, type Force, type Grab, type World } from '../solver.ts';
import type { Drag } from '../stage.ts';

export interface Chain {
  pin: Body;
  /** The links' joints and, last, the ball. */
  beads: Body[];
  links: Force[];
  length: number;
}

/** A chain of `n` rods from a pin, with a ball at the end, hanging at `angle` from the vertical. */
export function hang(w: World, at: Point, n: number, link: number, bead: number, ball: number, r: number, angle = 0): Chain {
  const pin = wall(at[0], at[1], 0.05, 0.05);
  const beads: Body[] = [], links: Force[] = [];
  let last = pin;
  for (let i = 1; i <= n; i++) {
    const d = i * link, end = i === n;
    const b = disc(at[0] + Math.sin(angle) * d, at[1] - Math.cos(angle) * d, end ? r : 0.02, end ? ball : bead, false);
    links.push(rod(last, b, link));
    beads.push(b);
    last = b;
  }
  for (const b of [pin, ...beads]) b.group = 1;
  w.bodies.push(pin, ...beads);
  w.links.push(...links);
  return { pin, beads, links, length: n * link };
}

/** How much longer the chain is than its links, as a share. */
export function stretch(c: Chain): number {
  let sum = 0;
  for (const f of c.links) sum += Math.hypot(f.a.q[0] - f.b!.q[0], f.a.q[1] - f.b!.q[1]);
  return sum / c.length - 1;
}

export function drawChain(p: Pen, c: Chain, hatch: number | false = 4): void {
  const at = (b: Body): Point => [p.x(b.q[0]), p.y(b.q[1])];
  const ball = c.beads.at(-1)!, r = (ball.shape as { r: number }).r * p.scale;
  const points = [c.pin, ...c.beads].map(at);
  // The last link ends at the surface of the ball.
  const [x0, y0] = points.at(-2)!, [x1, y1] = points.at(-1)!, d = Math.hypot(x1 - x0, y1 - y0) || 1;
  if (d > r) points[points.length - 1] = [x1 - ((x1 - x0) / d) * r, y1 - ((y1 - y0) / d) * r];
  p.chain(points, Math.max(5, Math.min(8, 0.045 * p.scale)));
  p.body(ball, { hatch });
  p.circle(points[0]![0], points[0]![1], 4, p.inks.ink);
}

/** The part of the bodies under a finger: inside first, then the nearest within reach. */
export function pick(bodies: readonly Body[], x: number, y: number, reach: number): Body | null {
  let best: Body | null = null, least = reach;
  for (const b of bodies) {
    if (b.fixed) continue;
    const c = Math.cos(b.q[2]), s = Math.sin(b.q[2]), dx = x - b.q[0], dy = y - b.q[1];
    const lx = Math.abs(c * dx + s * dy), ly = Math.abs(-s * dx + c * dy);
    const d = b.shape.kind === 'disc' ? Math.hypot(dx, dy) - b.shape.r : Math.hypot(Math.max(0, lx - b.shape.hw), Math.max(0, ly - b.shape.hh));
    if (d < least) [least, best] = [d, b];
  }
  return best;
}

/** Drags a body of the world by a spring. `strength` in newtons. */
export function pull(w: World, x: number, y: number, reach: number, strength: number): Drag | null {
  const body = pick(w.bodies, x, y, reach);
  if (!body) return null;
  let hand: Grab | null = null;
  return {
    move(mx, my) {
      if (!hand) w.links.push((hand = grab(body, inside(body, x, y), strength * 12, strength)));
      hand.to[0] = mx;
      hand.to[1] = my;
    },
    end: () => void (w.links = w.links.filter((f) => f !== hand)),
  };
}

/** A finger may have landed beside the body. */
function inside(b: Body, x: number, y: number): [number, number] {
  const size = b.shape.kind === 'disc' ? b.shape.r : Math.min(b.shape.hw, b.shape.hh);
  const dx = x - b.q[0], dy = y - b.q[1], d = Math.hypot(dx, dy);
  const far = b.shape.kind === 'disc' ? size : Math.hypot(b.shape.hw, b.shape.hh);
  return d <= far ? [x, y] : [b.q[0] + (dx / d) * size, b.q[1] + (dy / d) * size];
}

/** Draws the thread from the hand to what it pulls. */
export function drawHands(p: Pen, w: World): void {
  for (const f of w.links) {
    if (!('to' in f)) continue;
    const g = f as Grab, [ex, ey] = [g.rows[0]!.C, g.rows[1]!.C];
    if (!Number.isFinite(ex + ey)) continue;
    const to: Point = [p.x(g.to[0]), p.y(g.to[1])], from: Point = [p.x(g.a.q[0] + g.rows[1]!.JA[2]), p.y(g.a.q[1] - g.rows[0]!.JA[2])];
    p.line([from, to], p.inks.accent, 1.5, [2, 4]);
    p.circle(to[0], to[1], 4, p.inks.accent);
  }
}

/** Says whether anything still moves; a world that has been quiet for a second may stop its clock. */
export function restless(): (w: World) => boolean {
  let quiet = 0;
  return (w) => {
    const moves = w.bodies.some((b) => !b.fixed && Math.hypot(b.v[0], b.v[1]) + 0.1 * Math.abs(b.v[2]) > 0.006);
    quiet = moves ? 0 : quiet + 1;
    return quiet < 60;
  };
}

/** Four walls around the picture, so that nothing gets lost. */
export function enclose(w: World, [x0, x1, y0, y1]: readonly [number, number, number, number]): void {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, width = x1 - x0, height = y1 - y0;
  w.bodies.push(wall(cx, y0 - 0.5, width + 2, 1), wall(x0 - 0.5, cy, 1, height + 4), wall(x1 + 0.5, cy, 1, height + 4), wall(cx, y1 + 2.5, width + 2, 1));
}

export const newtons = (f: number): string => `${Math.round(f).toLocaleString('en-US')} N`;
export const percent = (x: number): string => `${(100 * Math.max(0, x)).toFixed(Math.abs(x) < 0.0995 ? 1 : 0)} %`;
