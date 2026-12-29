// Contacts of a box, sphere, capsule, cylinder or hull with a triangle of a solid surface. The mirror of wgsl/late/narrow-mesh*.wgsl.
//
// A is the shape, B the triangle, and the normal points from A to B as everywhere. A contact names its point on the triangle by the weights of the three
// corners. A corner or an edge belongs to several triangles, of which one answers for it.
import { SOLID_BOX, SOLID_CAPSULE, SOLID_CYLINDER, SOLID_HULL, type Solid } from './collide.ts';

const MOST = 4;
/** Contacts of a manifold share one normal. Candidates whose own differs by more than this cosine from that of the deepest are left out. */
const AGREE = 0.94;
/** What comes to an edge of a box at the height of the face beside it, give or take this share of its own radius, slides along that face and does not run into the edge. */
const GRAZE = 0.3;
/** How much further a cap may reach on one side than in its middle and still count as lying flat, metres. */
const FLAT = 0.002;
/** Steps towards the moment at which a gap closes. */
const ADVANCES = 3;
/** How far ahead, in steps. One is not enough for what is still gathering speed. */
const HORIZON = 2;

type Owns = (corner: number) => boolean;

/** Placed corners, one after the other. */
export type Corners = Float64Array;

export class TriangleSet {
  count = 0;
  readonly n = new Float64Array(3);
  readonly pA = new Float64Array(3 * MOST);
  readonly weights = new Float64Array(3 * MOST);
  readonly depth = new Float64Array(MOST);
  readonly feature = new Uint32Array(MOST);
}

const MAX = 48;
const candN = new Float64Array(3 * MAX), candA = new Float64Array(3 * MAX), candW = new Float64Array(3 * MAX), candDepth = new Float64Array(MAX), candFeature = new Uint32Array(MAX);
let found = 0;

const normal = new Float64Array(3), local = new Float64Array(3), beyond = new Float64Array(3);
const near = { w0: 0, w1: 0, w2: 0, edge: -1, corner: -1 };

/** Unit normal by the order of the corners; false for a triangle without area. */
export function normalOf(t: Corners, out: Float64Array): boolean {
  const ux = t[3] - t[0], uy = t[4] - t[1], uz = t[5] - t[2], vx = t[6] - t[0], vy = t[7] - t[1], vz = t[8] - t[2];
  const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.sqrt(x * x + y * y + z * z);
  if (!(l > 1e-12)) return false;
  out[0] = x / l; out[1] = y / l; out[2] = z / l;
  return true;
}

/** Closest point of the triangle to p, as weights, and which edge or corner it lies on (Ericson, Real-Time Collision Detection, 5.1.5). */
function closest(t: Corners, px: number, py: number, pz: number): void {
  near.edge = near.corner = -1;
  const abx = t[3] - t[0], aby = t[4] - t[1], abz = t[5] - t[2], acx = t[6] - t[0], acy = t[7] - t[1], acz = t[8] - t[2];
  const set = (w0: number, w1: number, w2: number, edge: number, corner: number): void => { near.w0 = w0; near.w1 = w1; near.w2 = w2; near.edge = edge; near.corner = corner; };
  const d1 = abx * (px - t[0]) + aby * (py - t[1]) + abz * (pz - t[2]), d2 = acx * (px - t[0]) + acy * (py - t[1]) + acz * (pz - t[2]);
  if (d1 <= 0 && d2 <= 0) return set(1, 0, 0, -1, 0);
  const d3 = abx * (px - t[3]) + aby * (py - t[4]) + abz * (pz - t[5]), d4 = acx * (px - t[3]) + acy * (py - t[4]) + acz * (pz - t[5]);
  if (d3 >= 0 && d4 <= d3) return set(0, 1, 0, -1, 1);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return set(1 - v, v, 0, 0, -1); }
  const d5 = abx * (px - t[6]) + aby * (py - t[7]) + abz * (pz - t[8]), d6 = acx * (px - t[6]) + acy * (py - t[7]) + acz * (pz - t[8]);
  if (d6 >= 0 && d5 <= d6) return set(0, 0, 1, -1, 2);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return set(1 - w, 0, w, 2, -1); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + d5 - d6); return set(0, 1 - w, w, 1, -1); }
  const f = 1 / (va + vb + vc);
  set(1 - (vb + vc) * f, vb * f, vc * f, -1, -1);
}

function add(nx: number, ny: number, nz: number, ax: number, ay: number, az: number, w0: number, w1: number, w2: number, depth: number, feature: number): void {
  if (found === MAX) return;
  const o = 3 * found;
  candN[o] = nx; candN[o + 1] = ny; candN[o + 2] = nz;
  candA[o] = ax; candA[o + 1] = ay; candA[o + 2] = az;
  candW[o] = w0; candW[o + 1] = w1; candW[o + 2] = w2;
  candDepth[found] = depth;
  candFeature[found++] = feature;
}

/** A point of the core of a round shape, radius `ra`, against the triangle. */
function roundPoint(t: Corners, px: number, py: number, pz: number, ra: number, rb: number, side: number, margin: number, deepest: number, edges: number, owns: Owns, feature: number): void {
  closest(t, px, py, pz);
  const { w0, w1, w2, edge, corner } = near;
  if ((edge >= 0 && !(edges & (1 << edge))) || (corner >= 0 && !owns(corner))) return;
  const [nx, ny, nz] = normal, reach = ra + rb;
  let dx = px - w0 * t[0] - w1 * t[3] - w2 * t[6], dy = py - w0 * t[1] - w1 * t[4] - w2 * t[7], dz = pz - w0 * t[2] - w1 * t[5] - w2 * t[8];
  // The way out: along the normal over the face, away from the edge beside it, and back through the sheet for what has come out on the wrong side.
  let distance = side * (dx * nx + dy * ny + dz * nz);
  const wrong = distance < 0;
  if (edge < 0 && corner < 0) { dx = side * nx; dy = side * ny; dz = side * nz; }
  else {
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz), s = wrong && l < deepest && distance < -0.5 * l ? -1 : 1;
    if (l < 1e-9) { dx = side * nx; dy = side * ny; dz = side * nz; distance = 0; }
    else { dx *= s / l; dy *= s / l; dz *= s / l; distance = s * l; }
  }
  if (distance - reach > margin || distance < -deepest) return;
  add(-dx, -dy, -dz, px - ra * dx, py - ra * dy, pz - ra * dz, w0, w1, w2, reach - distance, feature);
}

/** Closest points of the segments c +- e and p to p + d: parameters in [-1, 1] and [0, 1]. False if parallel or if they lie at an end of the second. */
let along1 = 0, along2 = 0;
function crossing(cx: number, cy: number, cz: number, ex: number, ey: number, ez: number, px: number, py: number, pz: number, dx: number, dy: number, dz: number): boolean {
  const rx = cx - px, ry = cy - py, rz = cz - pz;
  const a = ex * ex + ey * ey + ez * ez, e = dx * dx + dy * dy + dz * dz, b = ex * dx + ey * dy + ez * dz, c = ex * rx + ey * ry + ez * rz, f = dx * rx + dy * ry + dz * rz;
  const denominator = a * e - b * b;
  if (!(denominator > 1e-4 * a * e)) return false;
  along1 = (b * f - c * e) / denominator;
  along2 = (a * f - b * c) / denominator;
  return along1 > -1 && along1 < 1 && along2 > 0 && along2 < 1;
}

const way = new Float64Array(3), wayLow = new Float64Array(3), wayHigh = new Float64Array(3);

/**
 * How far a point is outside a cylinder or hull, along the normal of the face it is furthest beyond, which is left in `way`. Negative inside. It is a
 * convex function of the point, which makes its lowest value along an edge easy to find.
 */
export function outside({ p, R, half, radius, hull }: Solid, x: number, y: number, z: number): number {
  const dx = x - p[0], dy = y - p[1], dz = z - p[2];
  const lx = R[0] * dx + R[3] * dy + R[6] * dz, ly = R[1] * dx + R[4] * dy + R[7] * dz, lz = R[2] * dx + R[5] * dy + R[8] * dz;
  let far = -Infinity, nx = 0, ny = 0, nz = 0;
  if (hull) {
    for (const { normal: n, offset } of hull.faces) {
      const d = n[0] * lx + n[1] * ly + n[2] * lz - offset;
      if (d > far) { far = d; [nx, ny, nz] = n; }
    }
  } else {
    const across = Math.sqrt(lx * lx + lz * lz);
    far = Math.abs(ly) - half[1];
    ny = ly < 0 ? -1 : 1;
    if (across - radius > far && across > 1e-9) { far = across - radius; nx = lx / across; ny = 0; nz = lz / across; }
  }
  way[0] = R[0] * nx + R[1] * ny + R[2] * nz; way[1] = R[3] * nx + R[4] * ny + R[5] * nz; way[2] = R[6] * nx + R[7] * ny + R[8] * nz;
  return far;
}

/** Rounds of the search for the lowest point of an edge. Two are enough for most hulls, as many as this for a cylinder that is cut at a slant. */
const CUTS = 8;

function convexTouch(a: Solid, t: Corners, radius: number, side: number, closed: boolean, margin: number, held: number, edges: number, owns: Owns): void {
  const [nx, ny, nz] = normal, { p, R, half, hull } = a;
  const inner = hull ? hull.faces.reduce((least, f) => Math.min(least, f.offset), Infinity) : Math.min(a.radius, half[1]);
  const limit = Math.min(inner + radius + held, closed ? 3 * radius + margin : Infinity);
  // How far the shape reaches through the sheet, and what of it lies over the face.
  let lowest = Infinity;
  const point = (lx: number, ly: number, lz: number, feature: number): void => {
    const x = p[0] + R[0] * lx + R[1] * ly + R[2] * lz, y = p[1] + R[3] * lx + R[4] * ly + R[5] * lz, z = p[2] + R[6] * lx + R[7] * ly + R[8] * lz;
    const d = side * (nx * (x - t[0]) + ny * (y - t[1]) + nz * (z - t[2]));
    lowest = Math.min(lowest, d);
    if (d - radius > margin || d < -limit) return;
    closest(t, x - side * d * nx, y - side * d * ny, z - side * d * nz);
    if (near.edge >= 0 || near.corner >= 0) return;
    add(-side * nx, -side * ny, -side * nz, x, y, z, near.w0, near.w1, near.w2, radius - d, feature);
  };
  if (hull) hull.vertices.forEach((v, i) => point(v[0], v[1], v[2], 32 + i));
  else {
    // The lowest point of the rim and those a quarter turn on. On a cap that lies flat every one is the lowest, so they stay where they are on it.
    let ux = -side * (R[0] * nx + R[3] * ny + R[6] * nz), uz = -side * (R[2] * nx + R[5] * ny + R[8] * nz);
    const slant = Math.sqrt(ux * ux + uz * uz);
    if (slant * a.radius < FLAT) { ux = 1; uz = 0; } else { ux /= slant; uz /= slant; }
    for (let i = 0; i < 8; i++) {
      const c = [1, 0, -1, 0][i >> 1]! * a.radius, s = [0, 1, 0, -1][i >> 1]! * a.radius;
      point(c * ux - s * uz, i & 1 ? half[1] : -half[1], c * uz + s * ux, 32 + i);
    }
  }
  for (let k = 0; k < 3; k++) {
    const o = 3 * k, gap = outside(a, t[o], t[o + 1], t[o + 2]);
    if (gap - radius > margin || !owns(k)) continue;
    const [mx, my, mz] = way;
    add(mx, my, mz, t[o] - gap * mx, t[o + 1] - gap * my, t[o + 2] - gap * mz, k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0, radius - gap, 9 + k);
  }
  for (let k = 0; k < 3; k++) {
    if (!(edges & (1 << k))) continue;
    const i = 3 * k, j = 3 * ((k + 1) % 3), dx = t[j] - t[i], dy = t[j + 1] - t[i + 1], dz = t[j + 2] - t[i + 2], flat = 1e-3 * Math.sqrt(dx * dx + dy * dy + dz * dz);
    let low = 0, high = 1, atLow = outside(a, t[i], t[i + 1], t[i + 2]);
    wayLow.set(way);
    let down = way[0] * dx + way[1] * dy + way[2] * dz;
    let atHigh = outside(a, t[j], t[j + 1], t[j + 2]);
    wayHigh.set(way);
    let up = way[0] * dx + way[1] * dy + way[2] * dz;
    if (down > -flat || up < flat) continue;   // lowest at a corner
    let s = 0, least = 0;
    for (let n = 0; n < CUTS; n++) {
      // Where the planes at the two ends meet the edge at the same height. Nothing between them is lower.
      s = (atLow - atHigh + up * high - down * low) / (up - down);
      least = atLow + down * (s - low);
      const now = outside(a, t[i] + s * dx, t[i + 1] + s * dy, t[i + 2] + s * dz), slope = way[0] * dx + way[1] * dy + way[2] * dz;
      if (now - least < 2e-6) break;
      if (slope < 0) { low = s; atLow = now; down = slope; wayLow.set(way); }
      else { high = s; atHigh = now; up = slope; wayHigh.set(way); }
    }
    // The direction between the two that is square to the edge.
    const share = up / (up - down);
    let mx = share * wayLow[0] + (1 - share) * wayHigh[0], my = share * wayLow[1] + (1 - share) * wayHigh[1], mz = share * wayLow[2] + (1 - share) * wayHigh[2];
    const l = Math.sqrt(mx * mx + my * my + mz * mz);
    if (l < 0.3) continue;   // through a thin plate from one face to the other
    mx /= l; my /= l; mz /= l;
    const gap = least / l;
    // The way out is no longer than along the normal of the triangle, or this is not what touches.
    if (gap - radius > margin || gap < -limit || gap < Math.min(lowest, radius) - 1e-3) continue;
    add(mx, my, mz, t[i] + s * dx - gap * mx, t[i + 1] + s * dy - gap * my, t[i + 2] + s * dz - gap * mz, k === 0 ? 1 - s : k === 2 ? s : 0, k === 1 ? 1 - s : k === 0 ? s : 0,
      k === 2 ? 1 - s : k === 1 ? s : 0, radius - gap, 16 + k);
  }
}

/**
 * Fills `out`. `side` is +1 or -1: the side of the triangle, seen along its normal, on which A belongs. What touched it a step ago is not given up before it is `held` deeper than
 * its own size: a fast body can outrun the force that is still building up. `edges`: a bit for each that this
 * triangle answers for, `owns` tells it of corner k.
 */
function touching(a: Solid, t: Corners, radius: number, side: number, closed: boolean, margin: number, held: number, edges: number, owns: Owns, out: TriangleSet, sx: number, sy: number, sz: number): number {
  out.count = 0;
  found = 0;
  if (!normalOf(t, normal)) return 0;
  const [nx, ny, nz] = normal, { p, R, half } = a;
  const height = (x: number, y: number, z: number): number => side * (nx * (x - t[0]) + ny * (y - t[1]) + nz * (z - t[2]));
  if (a.kind === SOLID_BOX) {
    // Whatever is deeper touches the other side of the soft body, or nothing at all.
    const limit = Math.min(Math.min(half[0], half[1], half[2]) + radius + held, closed ? 3 * radius + margin : Infinity);
    for (let v = 0; v < 8; v++) {
      const sx = v & 1 ? half[0] : -half[0], sy = v & 2 ? half[1] : -half[1], sz = v & 4 ? half[2] : -half[2];
      const x = p[0] + R[0] * sx + R[1] * sy + R[2] * sz, y = p[1] + R[3] * sx + R[4] * sy + R[5] * sz, z = p[2] + R[6] * sx + R[7] * sy + R[8] * sz;
      const d = height(x, y, z);
      if (d - radius > margin || d < -limit) continue;
      closest(t, x - side * d * nx, y - side * d * ny, z - side * d * nz);
      if (near.edge >= 0 || near.corner >= 0) continue;
      add(-side * nx, -side * ny, -side * nz, x, y, z, near.w0, near.w1, near.w2, radius - d, 1 + v);
    }
    for (let k = 0; k < 3; k++) {
      // The corner against the nearest point of the box or, from inside, the nearest face.
      const dx = t[3 * k] - p[0], dy = t[3 * k + 1] - p[1], dz = t[3 * k + 2] - p[2];
      let far = 0, face = 0, least = Infinity;
      for (let i = 0; i < 3; i++) {
        local[i] = R[i] * dx + R[i + 3] * dy + R[i + 6] * dz;
        beyond[i] = local[i] - Math.max(-half[i], Math.min(half[i], local[i]));
        far += beyond[i] * beyond[i];
        const depth = half[i] - Math.abs(local[i]);
        if (depth < least) { least = depth; face = i; }
      }
      let gap = Math.sqrt(far);
      if (gap - radius > margin) continue;
      if (gap < 1e-9) {
        beyond.fill(0);
        beyond[face] = local[face] < 0 ? -1 : 1;
        gap = -least;
      } else {
        let under = -1, least = 0.5 * Math.sqrt(sx * sx + sy * sy + sz * sz);
        for (let i = 0; i < 3; i++) {
          const across = Math.abs(R[i] * sx + R[i + 3] * sy + R[i + 6] * sz);
          if (across < least && Math.abs(Math.abs(beyond[i]) - radius) < GRAZE * radius) { under = i; least = across; }
        }
        for (let i = 0; i < 3; i++) beyond[i] = under < 0 ? beyond[i] / gap : i === under ? Math.sign(beyond[i]) : 0;
        if (under >= 0) gap = Math.abs(local[under]) - half[under];
      }
      if (!owns(k)) continue;
      const [bx, by, bz] = beyond, mx = R[0] * bx + R[1] * by + R[2] * bz, my = R[3] * bx + R[4] * by + R[5] * bz, mz = R[6] * bx + R[7] * by + R[8] * bz, o = 3 * k;
      add(mx, my, mz, t[o] - gap * mx, t[o + 1] - gap * my, t[o + 2] - gap * mz, k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0, radius - gap, 9 + k);
    }
    // Between two edges the way out is no longer than along the normal or a face of the box, or they are not what touches.
    let shortest = radius - height(p[0], p[1], p[2]);
    for (let i = 0; i < 3; i++) shortest += Math.abs(R[i] * nx + R[i + 3] * ny + R[i + 6] * nz) * half[i];
    for (let i = 0; i < 3; i++) {
      let lo = Infinity, hi = -Infinity;
      for (let k = 0; k < 9; k += 3) {
        const x = R[i] * (t[k] - p[0]) + R[i + 3] * (t[k + 1] - p[1]) + R[i + 6] * (t[k + 2] - p[2]);
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
      shortest = Math.min(shortest, radius + half[i] - Math.max(lo, -hi));
    }
    const deep = Math.max(shortest, 0) + 1e-3;
    for (let k = 0; k < 3; k++) {
      if (!(edges & (1 << k))) continue;
      const i = 3 * k, j = 3 * ((k + 1) % 3), dx = t[j] - t[i], dy = t[j + 1] - t[i + 1], dz = t[j + 2] - t[i + 2];
      for (let axis = 0; axis < 3; axis++) {
        const ex = R[axis] * half[axis], ey = R[axis + 3] * half[axis], ez = R[axis + 6] * half[axis], u = (axis + 1) % 3, w = (axis + 2) % 3;
        let mx = ey * dz - ez * dy, my = ez * dx - ex * dz, mz = ex * dy - ey * dx;
        const l = Math.sqrt(mx * mx + my * my + mz * mz);
        if (!(l > 1e-2 * half[axis] * Math.sqrt(dx * dx + dy * dy + dz * dz))) continue;
        mx /= l; my /= l; mz /= l;
        if (mx * (t[i] - p[0]) + my * (t[i + 1] - p[1]) + mz * (t[i + 2] - p[2]) < 0) { mx = -mx; my = -my; mz = -mz; }
        // Of the four edges along this axis the one that reaches farthest towards the triangle.
        const alongU = R[u] * mx + R[u + 3] * my + R[u + 6] * mz, alongW = R[w] * mx + R[w + 3] * my + R[w + 6] * mz;
        const su = alongU < 0 ? -half[u] : half[u], sw = alongW < 0 ? -half[w] : half[w];
        const cx = p[0] + R[u] * su + R[w] * sw, cy = p[1] + R[u + 3] * su + R[w + 3] * sw, cz = p[2] + R[u + 6] * su + R[w + 6] * sw;
        if (!crossing(cx, cy, cz, ex, ey, ez, t[i], t[i + 1], t[i + 2], dx, dy, dz)) continue;
        const x = cx + along1 * ex, y = cy + along1 * ey, z = cz + along1 * ez;
        const gap = mx * (t[i] + along2 * dx - x) + my * (t[i + 1] + along2 * dy - y) + mz * (t[i + 2] + along2 * dz - z);
        if (gap - radius > margin || gap < -limit || radius - gap > deep) continue;
        add(mx, my, mz, x, y, z, k === 0 ? 1 - along2 : k === 2 ? along2 : 0, k === 1 ? 1 - along2 : k === 0 ? along2 : 0, k === 2 ? 1 - along2 : k === 1 ? along2 : 0, radius - gap,
          16 + 16 * k + 4 * axis + (su < 0 ? 1 : 0) + (sw < 0 ? 2 : 0));
      }
    }
  } else if (a.kind === SOLID_CAPSULE) {
    const ex = R[1] * half[1], ey = R[4] * half[1], ez = R[7] * half[1];
    for (const s of [-1, 1]) roundPoint(t, p[0] + s * ex, p[1] + s * ey, p[2] + s * ez, a.radius, radius, side, margin, a.radius + radius + held, edges, owns, s < 0 ? 1 : 2);
    for (let k = 0; k < 3; k++) {
      if (!(edges & (1 << k))) continue;
      const i = 3 * k, j = 3 * ((k + 1) % 3), dx = t[j] - t[i], dy = t[j + 1] - t[i + 1], dz = t[j + 2] - t[i + 2];
      if (!crossing(p[0], p[1], p[2], ex, ey, ez, t[i], t[i + 1], t[i + 2], dx, dy, dz)) continue;
      const x = p[0] + along1 * ex, y = p[1] + along1 * ey, z = p[2] + along1 * ez;
      let mx = t[i] + along2 * dx - x, my = t[i + 1] + along2 * dy - y, mz = t[i + 2] + along2 * dz - z, gap = Math.sqrt(mx * mx + my * my + mz * mz);
      if (gap < 1e-9) { mx = -side * nx; my = -side * ny; mz = -side * nz; }
      else {
        const s = side * (mx * nx + my * ny + mz * nz) > 0.5 * gap && gap < a.radius + radius + held ? -1 : 1;   // the axis has gone through the sheet
        mx *= s / gap; my *= s / gap; mz *= s / gap; gap *= s;
      }
      if (gap - a.radius - radius > margin) continue;
      add(mx, my, mz, x + a.radius * mx, y + a.radius * my, z + a.radius * mz, k === 0 ? 1 - along2 : k === 2 ? along2 : 0, k === 1 ? 1 - along2 : k === 0 ? along2 : 0,
        k === 2 ? 1 - along2 : k === 1 ? along2 : 0, a.radius + radius - gap, 4 + k);
    }
  } else if (a.kind === SOLID_CYLINDER || a.kind === SOLID_HULL) convexTouch(a, t, radius, side, closed, margin, held, edges, owns);
  else roundPoint(t, p[0], p[1], p[2], a.radius, radius, side, margin, a.radius + radius + held, edges, owns, 1);
  if (found === 0) return 0;

  let deepest = 0;
  for (let i = 1; i < found; i++) if (candDepth[i] > candDepth[deepest] + 1e-5) deepest = i;
  const mx = candN[3 * deepest], my = candN[3 * deepest + 1], mz = candN[3 * deepest + 2];
  out.n[0] = mx; out.n[1] = my; out.n[2] = mz;
  for (let pass = 0; pass < 2; pass++) {   // the deepest first, then as many others as fit
    for (let i = 0; i < found && out.count < MOST; i++) {
      if ((pass === 0) !== (i === deepest)) continue;
      const o = 3 * i;
      if (candN[o] * mx + candN[o + 1] * my + candN[o + 2] * mz < AGREE) continue;
      const c = 3 * out.count;
      for (let k = 0; k < 3; k++) { out.pA[c + k] = candA[o + k]; out.weights[c + k] = candW[o + k]; }
      out.depth[out.count] = candDepth[i];
      out.feature[out.count++] = candFeature[i];
    }
  }
  return out.count;
}

const moved = new Float64Array(9);

/**
 * The same for a triangle that will have moved by (sx, sy, sz) relative to A when the step is over. While the two are apart, the nearest points now say little about where
 * they will meet: a cloth that is pulled away under a plate would run into its rim from behind. So the normal and the points are those of the moment at
 * which the gap closes, and the depth is that of now along this normal.
 */
export function collideTriangle(a: Solid, t: Corners, radius: number, side: number, closed: boolean, margin: number, held: number, edges: number, owns: Owns, out: TriangleSet, sx: number, sy: number, sz: number): number {
  let share = 0;
  for (let n = 0; ; n++) {
    for (let k = 0; k < 9; k += 3) { moved[k] = t[k] + share * sx; moved[k + 1] = t[k + 1] + share * sy; moved[k + 2] = t[k + 2] + share * sz; }
    if (touching(a, moved, radius, side, closed, margin, held, edges, owns, out, sx, sy, sz) === 0) return 0;
    const along = out.n[0] * sx + out.n[1] * sy + out.n[2] * sz;
    // out.depth[0] is that of the deepest.
    if (n === ADVANCES || out.depth[0] > -1e-3 || share === HORIZON || along >= 0) {
      for (let i = 0; i < out.count; i++) out.depth[i] += share * along;
      return out.count;
    }
    share = Math.min(HORIZON, share + out.depth[0] / Math.min(along, -1e-9));
  }
}
