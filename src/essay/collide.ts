// Where two bodies touch, or nearly do. Discs and boxes, two dimensions.
import type { Body } from './solver.ts';

export interface Touch {
  /** From a to b, unit length. */
  nx: number;
  ny: number;
  /** The touching points in the frames of the two bodies. */
  la: [number, number];
  lb: [number, number];
  /** Names the corner or edge, so that the contact is recognised in the next step. */
  feature: number;
}

/** Pairs closer than this get a contact in advance. A contact with a gap exerts no force. */
const MARGIN = 0.02;

type Point = [number, number];

const toLocal = (b: Body, x: number, y: number): Point => {
  const c = Math.cos(b.q[2]), s = Math.sin(b.q[2]), dx = x - b.q[0], dy = y - b.q[1];
  return [c * dx + s * dy, -s * dx + c * dy];
};

export function collide(a: Body, b: Body): Touch[] {
  const reach = radius(a) + radius(b) + MARGIN;
  if ((a.q[0] - b.q[0]) ** 2 + (a.q[1] - b.q[1]) ** 2 > reach * reach) return [];
  if (a.shape.kind === 'disc') return b.shape.kind === 'disc' ? discs(a, b, a.shape.r, b.shape.r) : flip(boxDisc(b, a, a.shape.r));
  return b.shape.kind === 'disc' ? boxDisc(a, b, b.shape.r) : boxes(a, b);
}

const radius = (b: Body): number => (b.shape.kind === 'disc' ? b.shape.r : Math.hypot(b.shape.hw, b.shape.hh));
const flip = (touches: Touch[]): Touch[] => touches.map((t) => ({ nx: -t.nx, ny: -t.ny, la: t.lb, lb: t.la, feature: t.feature }));

function discs(a: Body, b: Body, ra: number, rb: number): Touch[] {
  const dx = b.q[0] - a.q[0], dy = b.q[1] - a.q[1], d = Math.hypot(dx, dy);
  if (d > ra + rb + MARGIN || d === 0) return [];
  const nx = dx / d, ny = dy / d;
  return [{ nx, ny, la: toLocal(a, a.q[0] + ra * nx, a.q[1] + ra * ny), lb: toLocal(b, b.q[0] - rb * nx, b.q[1] - rb * ny), feature: 0 }];
}

function boxDisc(a: Body, b: Body, r: number): Touch[] {
  const { hw, hh } = a.shape as { hw: number; hh: number };
  const [x, y] = toLocal(a, b.q[0], b.q[1]);
  let px = Math.min(hw, Math.max(-hw, x)), py = Math.min(hh, Math.max(-hh, y));
  let nx = x - px, ny = y - py, d = Math.hypot(nx, ny);
  if (d > r + MARGIN) return [];
  if (d < 1e-9) {
    // The centre is inside: leave by the nearest side.
    if (hw - Math.abs(x) < hh - Math.abs(y)) [nx, ny, px] = [Math.sign(x) || 1, 0, hw * (Math.sign(x) || 1)];
    else [nx, ny, py] = [0, Math.sign(y) || 1, hh * (Math.sign(y) || 1)];
    d = 1;
  }
  nx /= d;
  ny /= d;
  const c = Math.cos(a.q[2]), s = Math.sin(a.q[2]);
  const wx = c * nx - s * ny, wy = s * nx + c * ny;
  return [{ nx: wx, ny: wy, la: [px, py], lb: toLocal(b, b.q[0] - r * wx, b.q[1] - r * wy), feature: 0 }];
}

/** The side of one box that the other overlaps least decides the normal; the nearest side of the other is cut to its width. */
function boxes(a: Body, b: Body): Touch[] {
  const sa = deepestSide(a, b), sb = deepestSide(b, a);
  if (sa.gap > MARGIN || sb.gap > MARGIN) return [];
  // The preference for a keeps the choice from alternating when both are equal.
  const swap = sb.gap > sa.gap + 1e-3;
  const [ref, inc, side] = swap ? [b, a, sb.side] : [a, b, sa.side];
  const [nx, ny] = normalOf(ref, side), tx = -ny, ty = nx;
  const { hw, hh } = ref.shape as { hw: number; hh: number };
  const depth = side % 2 === 0 ? hw : hh, half = side % 2 === 0 ? hh : hw;

  // The side of the other box that faces this one most.
  let facing = 0, least = Infinity;
  for (let i = 0; i < 4; i++) {
    const [mx, my] = normalOf(inc, i), dot = mx * nx + my * ny;
    if (dot < least - 1e-9) [least, facing] = [dot, i];
  }
  const ends = [corner(inc, facing), corner(inc, (facing + 1) % 4)];
  const along = ends.map(([x, y]) => (x - ref.q[0]) * tx + (y - ref.q[1]) * ty);
  const out: Touch[] = [];
  ends.forEach((end, i) => {
    const other = ends[1 - i]!, s = along[i]!, o = along[1 - i]!;
    const cut = Math.min(half, Math.max(-half, s));
    // Both ends beyond the same edge: nothing faces this side.
    if (Math.abs(s) > half && Math.abs(o) > half && s * o > 0) return;
    const t = o === s ? 0 : (cut - s) / (o - s);
    const x = end[0] + t * (other[0] - end[0]), y = end[1] + t * (other[1] - end[1]);
    const gap = (x - ref.q[0]) * nx + (y - ref.q[1]) * ny - depth;
    if (gap > MARGIN) return;
    const onRef = toLocal(ref, x - gap * nx, y - gap * ny), onInc = toLocal(inc, x, y);
    out.push({ nx: swap ? -nx : nx, ny: swap ? -ny : ny, la: swap ? onInc : onRef, lb: swap ? onRef : onInc, feature: (swap ? 100 : 0) + side * 10 + facing * 2 + i });
  });
  return out;
}

/** Sides 0 to 3 look towards +x, +y, -x, -y of the body; corner i is where side i begins. */
function normalOf(b: Body, side: number): Point {
  const a = b.q[2] + (side * Math.PI) / 2;
  return [Math.cos(a), Math.sin(a)];
}
export function corner(b: Body, i: number): Point {
  const { hw, hh } = b.shape as { hw: number; hh: number };
  const x = i === 0 || i === 1 ? hw : -hw, y = i === 1 || i === 2 ? hh : -hh;
  const c = Math.cos(b.q[2]), s = Math.sin(b.q[2]);
  return [b.q[0] + c * x - s * y, b.q[1] + s * x + c * y];
}

function deepestSide(a: Body, b: Body): { side: number; gap: number } {
  const { hw, hh } = a.shape as { hw: number; hh: number };
  let side = 0, gap = -Infinity;
  for (let i = 0; i < 4; i++) {
    const [nx, ny] = normalOf(a, i);
    let nearest = Infinity;
    for (let k = 0; k < 4; k++) {
      const [x, y] = corner(b, k);
      nearest = Math.min(nearest, (x - a.q[0]) * nx + (y - a.q[1]) * ny);
    }
    const g = nearest - (i % 2 === 0 ? hw : hh);
    if (g > gap) [gap, side] = [g, i];
  }
  return { side, gap };
}
