// Figures 4 and 6: three blocks on a soft and a stiff spring, solved side by side (Fig. 2 of the paper).
import type { Pen, Point } from '../ink.ts';
import type { Drag, Figure, Stage } from '../stage.ts';
import { disc, grab, rod, wall, World, type Body, type Force, type Grab, type Params } from '../solver.ts';
import { restless } from './bench.ts';

const SOFT = 400, UPPER = 0.72, LOWER = 0.52, HALF = 0.15, DAMPING = 4;
/** Frames that the chart covers. */
const SPAN = 480;
/** So stiff that no hard limit matters: a spring then keeps its true stiffness, which is Vertex Block Descent. */
const TRUE: Partial<Params> = { fixedStiffness: Infinity };

interface Column {
  name: string;
  world: World;
  /** The two that move. */
  middle: Body;
  low: Body;
  stiff: Force;
  /** How far the middle block hangs below its place, over the last seconds, and the most of it. */
  sag: number[];
  worst: number;
  hand: Grab | null;
}

function column(name: string, params: Partial<Params>, ratio: number): Column {
  const world = new World({ ...params, guess: 'free' });
  world.collisions = false;
  const top = wall(0, 0, 2 * HALF, 2 * HALF), middle = disc(0, -UPPER, HALF, 1, false), low = disc(0, -UPPER - LOWER, HALF, 1, false);
  const stiff = rod(middle, low, LOWER, SOFT * ratio, DAMPING);
  world.bodies.push(top, middle, low);
  world.links.push(rod(top, middle, UPPER, SOFT, DAMPING), stiff);
  return { name, world, middle, low, stiff, sag: [], worst: 0, hand: null };
}

export function springs(s: Stage, repaired: boolean): Figure {
  let ratio = 1000, passes = 5;
  let columns: Column[] = [];
  let lively = restless();
  /** Stiffness that the solver gave the stiff spring, over the last seconds. */
  let trace: number[] = [];

  const build = (): void => {
    columns = [
      column('VBD', { ...TRUE, iterations: passes }, ratio),
      ...(repaired ? [column('AVBD', { iterations: passes }, ratio)] : []),
      column('exact', { ...TRUE, iterations: 1 }, ratio),
    ];
    trace = [];
    lively = restless();
  };
  s.bind('ratio', (x) => {
    ratio = 10 ** x;
    s.show('ratio', `1 : ${Math.round(ratio).toLocaleString('en-US')}`);
    build();
  });
  s.bind('passes', (n) => {
    passes = n;
    s.show('passes', String(n));
    build();
  });
  s.press('again', build);

  const step = (): void => {
    for (const c of columns) {
      if (c.name === 'exact') exactStep(c, ratio);
      else c.world.step();
      const sag = -UPPER - c.middle.q[1];
      c.worst = Math.max(c.worst, sag);
      c.sag.push(sag);
      if (c.sag.length > SPAN) c.sag.shift();
    }
    if (repaired) trace.push(columns[1]!.stiff.rows[0]!.k);
    if (trace.length > SPAN) trace.shift();
  };

  const VIEW = [0, repaired ? 2.62 : 1.9, -2.6, 0.36] as const;
  const centre = (i: number): number => 0.4 + i * (repaired ? 0.78 : 0.92);

  function drawColumn(p: Pen, c: Column, i: number): void {
    const { inks } = p, x = centre(i);
    const at = (b: Body): Point => [p.x(x + b.q[0]), p.y(b.q[1])];
    const half = HALF * p.scale;
    const block = ([bx, by]: Point, fixed: boolean): void => {
      p.ctx.beginPath();
      p.ctx.rect(bx - half, by - half, 2 * half, 2 * half);
      p.finish(inks.slip, null);
      if (fixed) p.hatch(inks.soft, 5);
      p.ctx.beginPath();
      p.ctx.rect(bx - half, by - half, 2 * half, 2 * half);
      p.finish(null, inks.ink);
    };
    const top = at(c.world.bodies[0]!), middle = at(c.middle), low = at(c.low);
    p.coil([top[0], top[1] + half], [middle[0], middle[1] - half], 6, half * 0.55, inks.ink, 1.2);
    p.coil([middle[0], middle[1] + half], [low[0], low[1] - half], 6, half * 0.55, inks.ink, 3);
    block(top, true);
    block(middle, false);
    block(low, false);
    p.text(c.name === 'exact' ? 'exact solution' : c.name, top[0], top[1] - half - 10, { align: 'center', bold: c.name !== 'exact', color: c.name === 'exact' ? inks.soft : inks.ink });
    // How far down the middle block has been, against where the exact one is now.
    const beyond = p.y(-UPPER - c.worst) > p.height - 12, deepest = beyond ? p.height - 12 : p.y(-UPPER - c.worst), mark = middle[0] + half + 7;
    if (beyond) p.arrow([mark, p.y(-UPPER)], [mark, deepest], inks.accent);
    else p.line([[mark, p.y(-UPPER)], [mark, deepest]], inks.accent, 2);
    if (!beyond) p.line([[mark - 4, deepest], [mark + 4, deepest]], inks.accent, 2);
    p.text(c.worst < 1 ? `${Math.round(100 * c.worst)} cm` : `${c.worst.toFixed(1)} m`, mark + 8, deepest + (beyond ? 0 : 5), { color: inks.accent });
    if (c.hand) {
      const to: Point = [p.x(x + c.hand.to[0]), p.y(c.hand.to[1])];
      p.line([low, to], inks.accent, 1.5, [2, 4]);
      p.circle(...to, 4, inks.accent);
    }
  }

  return {
    tick() {
      step();
      return lively(columns.at(-1)!.world) || columns.some((c) => c.name === 'VBD' && Math.abs(c.middle.v[1]) > 0.02);
    },
    finish() {
      for (let i = 0; i < 480; i++) step();
    },
    take(x, y, reach): Drag | null {
      const i = columns.findIndex((c, j) => Math.hypot(x - centre(j) - c.low.q[0], y - c.low.q[1]) < HALF + reach);
      if (i < 0) return null;
      return {
        move(mx, my) {
          const to: [number, number] = [Math.max(-0.3, Math.min(0.3, mx - centre(i))), my];
          for (const c of columns) {
            if (!c.hand) c.world.links.push((c.hand = grab(c.low, [c.low.q[0], c.low.q[1]], 600, 60)));
            c.hand.to[0] = to[0];
            c.hand.to[1] = to[1];
          }
        },
        end() {
          for (const c of columns) {
            c.world.links = c.world.links.filter((f) => f !== c.hand);
            c.hand = null;
          }
        },
      };
    },
    spots: () => columns.map((c, i) => [centre(i) + c.low.q[0], c.low.q[1]] as const),
    draw(p) {
      const chart = p.width > 560;
      p.frame(VIEW, 0, chart ? p.width * (repaired ? 0.58 : 0.46) : p.width);
      p.line([[p.x(0.12), p.y(-UPPER)], [p.x(centre(columns.length - 1) + 0.3), p.y(-UPPER)]], p.inks.faint, 1, [2, 4]);
      columns.forEach((c, i) => drawColumn(p, c, i));
      if (chart && repaired) stiffnessChart(p, [p.width * 0.65, p.width - 4, 56, p.height - 44], trace, SOFT * ratio);
      if (chart && !repaired) sagChart(p, [p.width * 0.54, p.width - 4, 56, p.height - 44], columns[0]!.sag, columns[1]!.sag);
      if (repaired) s.show('used', `${Math.round(trace.at(-1) ?? 0).toLocaleString('en-US')} N/m`);
      if (repaired) s.show('true', `${Math.round(SOFT * ratio).toLocaleString('en-US')} N/m`);
    },
  };
}

/** The same step solved as one system for both blocks: Newton's method on Eq. 1 with all four numbers at once. */
export function exactStep(c: Pick<Column, 'middle' | 'low' | 'hand' | 'stiff' | 'world'>, ratio: number): void {
  const h = 1 / 60, m = 1 / (h * h), free = [c.middle, c.low] as const;
  const start = free.map((b) => [b.q[0], b.q[1]]);
  const y = free.map((b) => [b.q[0] + h * b.v[0], b.q[1] + h * b.v[1] - h * h * 9.81]);
  const q = [...start[0]!, ...start[1]!];
  for (let n = 0; n < 40; n++) {
    const g = q.map((v, i) => m * (v - y[i >> 1]![i & 1]!));
    const H = q.map((_, i) => q.map((__, j) => (i === j ? m : 0)));
    const spring = (a: number, b: number, length: number, k0: number): void => {
      const from = a < 0 ? [0, 0] : start[a >> 1]!, before = Math.hypot(start[b >> 1]![0]! - from[0]!, start[b >> 1]![1]! - from[1]!) - length;
      const dx = q[b]! - (a < 0 ? 0 : q[a]!), dy = q[b + 1]! - (a < 0 ? 0 : q[a + 1]!), d = Math.hypot(dx, dy) || 1e-9, nx = dx / d, ny = dy / d;
      const k = k0 + DAMPING / h, f = k0 * (d - length) + (DAMPING / h) * (d - length - before), side = Math.max(0, f / d);
      const K = [[k * nx * nx + side * ny * ny, (k - side) * nx * ny], [(k - side) * nx * ny, k * ny * ny + side * nx * nx]];
      [nx, ny].forEach((e, i) => {
        g[b + i]! += f * e;
        if (a >= 0) g[a + i]! -= f * e;
        for (let j = 0; j < 2; j++) {
          H[b + i]![b + j]! += K[i]![j]!;
          if (a < 0) continue;
          H[a + i]![a + j]! += K[i]![j]!;
          H[a + i]![b + j]! -= K[i]![j]!;
          H[b + i]![a + j]! -= K[i]![j]!;
        }
      });
    };
    spring(-1, 0, UPPER, SOFT);
    spring(0, 2, LOWER, SOFT * ratio);
    if (c.hand) {
      const dx = q[2]! - c.hand.to[0], dy = q[3]! - c.hand.to[1], reach = Math.max(1, (600 * Math.hypot(dx, dy)) / 60);
      g[2]! += (600 * dx) / reach;
      g[3]! += (600 * dy) / reach;
      H[2]![2]! += 600;
      H[3]![3]! += 600;
    }
    const d = solve(H, g);
    for (let i = 0; i < 4; i++) q[i]! -= d[i]!;
    if (Math.max(...d.map(Math.abs)) < 1e-10) break;
  }
  free.forEach((b, i) => {
    b.start = [...b.q];
    b.v = [(q[2 * i]! - start[i]![0]!) / h, (q[2 * i + 1]! - start[i]![1]!) / h, 0];
    b.q = [q[2 * i]!, q[2 * i + 1]!, 0];
  });
}

/** Elimination without pivoting: H is positive definite. */
function solve(H: number[][], g: number[]): number[] {
  const n = g.length, x = [...g];
  for (let i = 0; i < n; i++) {
    for (let r = i + 1; r < n; r++) {
      const t = H[r]![i]! / H[i]![i]!;
      for (let c = i; c < n; c++) H[r]![c]! -= t * H[i]![c]!;
      x[r]! -= t * x[i]!;
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let c = i + 1; c < n; c++) x[i]! -= H[i]![c]! * x[c]!;
    x[i]! /= H[i]![i]!;
  }
  return x;
}

const SUPER = '⁰¹²³⁴⁵⁶⁷⁸⁹';

type Frame = readonly [left: number, right: number, top: number, bottom: number];

/** Grid lines with their labels, and the length of the time axis. */
function chart(p: Pen, [left, right, , bottom]: Frame, y: (v: number) => number, ticks: readonly number[], label: (v: number) => string): void {
  const { inks } = p;
  for (const t of ticks) {
    p.line([[left, y(t)], [right, y(t)]], inks.faint, 0.5);
    p.text(label(t), left - 8, y(t) + 5, { align: 'right', size: 14, color: inks.soft });
  }
  p.text(`${SPAN / 60} seconds`, right, bottom + 22, { align: 'right', size: 14, color: inks.soft });
}

function sagChart(p: Pen, frame: Frame, vbd: readonly number[], exact: readonly number[]): void {
  const [left, right, top, bottom] = frame, { inks, ctx } = p;
  // A round number of steps, at least down to a metre.
  const most = Math.max(1, ...vbd), pace = [0.25, 0.5, 1, 2, 5, 10, 20, 50].find((t) => most / t <= 5) ?? 100, low = Math.ceil(most / pace) * pace;
  const y = (v: number): number => top + (v / low) * (bottom - top), x = (i: number): number => left + (i / SPAN) * (right - left);
  chart(p, frame, y, Array.from({ length: Math.round(low / pace) + 1 }, (_, i) => i * pace), (v) => (v === 0 ? '0' : `${v} m`));
  p.text('how far the soft spring is stretched', left - 28, top - 24, { size: 14, color: inks.soft });
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top - 12, right - left, bottom - top + 16);
  ctx.clip();
  if (exact.length > 1) p.line(exact.map((v, i): Point => [x(i), y(v)]), inks.soft, 1.5);
  if (vbd.length > 1) p.line(vbd.map((v, i): Point => [x(i), y(v)]), inks.accent, 2);
  ctx.restore();
  p.text('exact solution', right, y(exact.at(-1) ?? 0) - 9, { align: 'right', size: 14, color: inks.soft });
  if (vbd.length > 60) p.text('VBD', Math.min(right - 30, x(vbd.length) + 6), y(vbd.at(-1)!) + (vbd.length > SPAN - 40 ? -10 : 5), { size: 14, color: inks.accent });
}

function stiffnessChart(p: Pen, frame: Frame, trace: readonly number[], truth: number): void {
  const [left, right, top, bottom] = frame, { inks } = p, lo = 2, hi = 7;
  const y = (k: number): number => bottom - ((Math.log10(k) - lo) / (hi - lo)) * (bottom - top), x = (i: number): number => left + (i / SPAN) * (right - left);
  chart(p, frame, y, [2, 3, 4, 5, 6, 7].map((e) => 10 ** e), (v) => `10${SUPER[Math.round(Math.log10(v))]}`);
  p.text('stiffness in N/m', left - 28, top - 24, { size: 14, color: inks.soft });
  p.line([[left, y(truth)], [right, y(truth)]], inks.ink, 1.5, [6, 5]);
  p.text('stiff spring, as it really is', right, y(truth) - 7, { align: 'right', size: 14 });
  p.line([[left, y(SOFT)], [right, y(SOFT)]], inks.soft, 1.5);
  p.text('soft spring', right, y(SOFT) + 18, { align: 'right', size: 14, color: inks.soft });
  if (trace.length > 1) p.line(trace.map((k, i): Point => [x(i), y(k)]), inks.accent, 2);
  if (truth > 40_000) p.text('as AVBD uses it', right, y(trace.at(-1) ?? 1000) - 9, { align: 'right', size: 14, color: inks.accent });
}
