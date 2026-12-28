// The quantity that one time step makes as small as possible (Eq. 1), for a ball in the plane that hangs on a spring.

export interface Landscape {
  /** Mass / h^2, N/m. */
  inertia: number;
  /** Where the ball would go without the spring. */
  y: readonly [number, number];
  /** The spring starts at the origin. */
  length: number;
  k: number;
}

export function cost(l: Landscape, x: number, y: number): number {
  const s = Math.hypot(x, y) - l.length;
  return 0.5 * l.inertia * ((x - l.y[0]) ** 2 + (y - l.y[1]) ** 2) + 0.5 * l.k * s * s;
}

/** Derivative of the cost: zero where the forces balance. */
export function slope(l: Landscape, x: number, y: number): [number, number] {
  const r = Math.hypot(x, y) || 1e-9, pull = (l.k * (r - l.length)) / r;
  return [l.inertia * (x - l.y[0]) + pull * x, l.inertia * (y - l.y[1]) + pull * y];
}

/** The way down from `from`, by the block solve of the paper (Eq. 4 and the diagonal of Sec. 3.5) in small moves. Ends at the lowest point. */
export function descend(l: Landscape, from: readonly [number, number], caution = 0.3): [number, number][] {
  let [x, y] = from;
  if (Math.hypot(x, y) < 1e-3) x = 1e-3;
  const way: [number, number][] = [[x, y]];
  for (let i = 0; i < 400; i++) {
    const r = Math.hypot(x, y) || 1e-9, nx = x / r, ny = y / r, f = Math.abs(l.k * (r - l.length)) / r;
    const [gx, gy] = slope(l, x, y);
    const a = l.inertia + l.k * nx * nx + f * Math.abs(ny), b = l.k * nx * ny, d = l.inertia + l.k * ny * ny + f * Math.abs(nx);
    const det = a * d - b * b;
    const t = i < 12 ? caution : 1;
    x -= (t * (d * gx - b * gy)) / det;
    y -= (t * (a * gy - b * gx)) / det;
    way.push([x, y]);
    if (Math.hypot(gx, gy) < 1e-7 * l.inertia) break;
  }
  return way;
}

/** Lines of equal cost over a grid (marching squares): pairs of points, in grid units. */
export function contour(values: Float32Array, columns: number, level: number): number[] {
  const out: number[] = [];
  const rows = values.length / columns;
  for (let j = 0; j + 1 < rows; j++) {
    for (let i = 0; i + 1 < columns; i++) {
      const at = j * columns + i;
      const a = values[at]! - level, b = values[at + 1]! - level, c = values[at + columns + 1]! - level, d = values[at + columns]! - level;
      const cuts: number[] = [];
      if (a > 0 !== b > 0) cuts.push(i + a / (a - b), j);
      if (b > 0 !== c > 0) cuts.push(i + 1, j + b / (b - c));
      if (d > 0 !== c > 0) cuts.push(i + d / (d - c), j + 1);
      if (a > 0 !== d > 0) cuts.push(i, j + a / (a - d));
      out.push(...cuts);
    }
  }
  return out;
}
