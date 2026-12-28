// Augmented Vertex Block Descent in two dimensions, small enough to be read in one sitting. It drives the figures of
// how-it-works.html. Line and equation numbers are those of the paper; the full solver is in src/cpu and src/gpu.
//
// Bodies are discs and boxes with position (x, y) in metres and angle a. y points up. Constraints are rows with an error C, a
// derivative J of three numbers per body, a stiffness k and a multiplier lambda. The force on a body is -(k C + lambda) J.
import { colorGreedily } from './coloring.ts';
import { collide, type Touch } from './collide.ts';

export type Shape = { kind: 'disc'; r: number } | { kind: 'box'; hw: number; hh: number };
type Triple = [number, number, number];

export interface Body {
  /** x, y and angle. */
  q: Triple;
  v: Triple;
  shape: Shape;
  /** Mass, mass, moment of inertia. Infinity in the third place: it does not turn. */
  mass: Triple;
  fixed: boolean;
  mu: number;
  /** Bodies of the same group do not collide. 0: with all. */
  group: number;
  /** Where the step began, and where inertia and gravity alone would lead (Eq. 2). */
  start: Triple;
  target: Triple;
  /** Acceleration of the last step along y, for the initial guess. */
  lastAy: number;
}

export interface Row {
  C: number;
  /** Error at the start of the step. */
  C0: number;
  JA: Triple;
  JB: Triple;
  k: number;
  lambda: number;
  /** What the row pushed with after the last pass, N. The same as lambda where there is one. */
  force: number;
  /** Bounds of the multiplier. */
  lo: number;
  hi: number;
  /** The true stiffness of a spring; Infinity for a hard constraint. */
  kTrue: number;
  /** Damping of a spring, N s/m. */
  damping: number;
  /** Second derivative of C as a diagonal, per body (Sec. 3.5). */
  GA: Triple;
  GB: Triple;
}

export interface Force {
  a: Body;
  b: Body | null;
  rows: Row[];
  /** kg. Mass that hangs on a link, if it is known. The link then starts at a stiffness that suits it (docs/NUMERICS.md). */
  carries?: number;
  /** Sets C, J and G from the present poses. */
  evaluate(alpha: number): void;
}

export interface Params {
  h: number;
  iterations: number;
  gravity: number;
  alpha: number;
  contactAlpha: number;
  /** Growth of the stiffness, in units of the effective mass / h^2, per metre of error. */
  beta: number;
  gamma: number;
  /** Stiffness at the first touch, in units of the effective mass / h^2. */
  kStart: number;
  /**
   * Where a step starts to search. 'adaptive': where the body would fall if it fell last time, and where it is if it was held (Algorithm 1,
   * line 4). 'free': always as if nothing held it, which shows most plainly how far the passes come by themselves.
   */
  guess: 'adaptive' | 'free';
  /** Off: a constraint is a spring and nothing else. */
  multiplier: boolean;
  /** Stiffness of all hard constraints when nothing may grow, N/m. That, without multipliers, is Vertex Block Descent. */
  fixedStiffness: number | null;
}

export const DEFAULTS: Readonly<Params> = {
  h: 1 / 60, iterations: 10, gravity: 9.81, alpha: 0.95, contactAlpha: 0.99, beta: 10, gamma: 0.99, kStart: 1, guess: 'adaptive', multiplier: true, fixedStiffness: null,
};

const LARGEST = 1e10;
/** m/s^2. A contact that carried the force F starts at the stiffness F / (CONTACT_LOAD h^2), as in the full solver. */
const CONTACT_LOAD = 100;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

export const disc = (x: number, y: number, r: number, m: number, turns = true): Body => body([x, y, 0], { kind: 'disc', r }, [m, m, turns ? 0.5 * m * r * r : Infinity]);
export const box = (x: number, y: number, w: number, h: number, m: number, a = 0): Body =>
  body([x, y, a], { kind: 'box', hw: w / 2, hh: h / 2 }, [m, m, (m * (w * w + h * h)) / 12]);
export const wall = (x: number, y: number, w: number, h: number, a = 0): Body => ({ ...box(x, y, w, h, 1, a), fixed: true });

function body(q: Triple, shape: Shape, mass: Triple): Body {
  return { q, v: [0, 0, 0], shape, mass, fixed: false, mu: 0.5, group: 0, start: [...q], target: [...q], lastAy: 0 };
}

export function row(kTrue = Infinity, lo = -Infinity, hi = Infinity): Row {
  return { C: 0, C0: 0, JA: [0, 0, 0], JB: [0, 0, 0], GA: [0, 0, 0], GB: [0, 0, 0], k: 0, lambda: 0, force: 0, lo, hi, kTrue, damping: 0 };
}

/** Mass / h^2 that the two sides of a row feel together: the natural unit for its stiffness. */
function unit(f: Force, r: Row, h: number): number {
  let w = 0;
  if (!f.a.fixed) for (let i = 0; i < 2; i++) w += r.JA[i]! ** 2 / f.a.mass[i]!;
  if (f.b && !f.b.fixed) for (let i = 0; i < 2; i++) w += r.JB[i]! ** 2 / f.b.mass[i]!;
  return w > 0 ? 1 / (w * h * h) : 0;
}

/** Keeps the centres of two bodies at a distance: a rod when `k` is Infinity, else a spring. */
export function rod(a: Body, b: Body, length: number, k = Infinity, damping = 0): Force {
  const r = row(k);
  r.damping = damping;
  return {
    a, b, rows: [r],
    evaluate(alpha) {
      const dx = a.q[0] - b.q[0], dy = a.q[1] - b.q[1], d = Math.hypot(dx, dy) || 1e-9;
      const nx = dx / d, ny = dy / d;
      r.C = d - length - (k === Infinity ? alpha * r.C0 : 0);
      r.JA = [nx, ny, 0];
      r.JB = [-nx, -ny, 0];
      // d2C/dx2 = (1 - n n^T) / d; the norms of its columns are |ny| / d and |nx| / d.
      r.GA = r.GB = [Math.abs(ny) / d, Math.abs(nx) / d, 0];
    },
  };
}

/** The visitor's hand: a spring from a point of the body to the pointer, which gives way before it breaks anything. */
export interface Grab extends Force {
  to: [number, number];
}
export function grab(a: Body, at: [number, number], k: number, strength: number): Grab {
  const c = Math.cos(a.q[2]), s = Math.sin(a.q[2]);
  const dx = at[0] - a.q[0], dy = at[1] - a.q[1];
  const lx = c * dx + s * dy, ly = -s * dx + c * dy;
  const rows = [row(k, -strength, strength), row(k, -strength, strength)];
  const to: [number, number] = [at[0], at[1]];
  return {
    a, b: null, rows, to,
    evaluate() {
      const ca = Math.cos(a.q[2]), sa = Math.sin(a.q[2]);
      const rx = ca * lx - sa * ly, ry = sa * lx + ca * ly;
      const ex = a.q[0] + rx - to[0], ey = a.q[1] + ry - to[1];
      // A hand that is far away pulls with its full strength and no more.
      const reach = Math.max(1, (k * Math.hypot(ex, ey)) / strength);
      rows[0]!.C = ex / reach;
      rows[1]!.C = ey / reach;
      rows[0]!.JA = [1, 0, -ry];
      rows[1]!.JA = [0, 1, rx];
      rows[0]!.GA = [0, 0, Math.abs(rx)];
      rows[1]!.GA = [0, 0, Math.abs(ry)];
    },
  };
}

/** One touching point. Row 0 keeps the bodies apart and can only push; row 1 is friction, bounded by row 0 (Eq. 15). */
export interface Contact extends Force {
  b: Body;
  key: string;
  touch: Touch;
  sticks: boolean;
}

function contact(a: Body, b: Body, touch: Touch, old: Contact | undefined): Contact {
  const { nx, ny } = touch;
  // The arms from the centres to the touching points. A contact that did not slip keeps its old points, so that it remembers how far it has crept.
  if (old?.sticks && a.shape.kind === 'box' && b.shape.kind === 'box') touch = { ...touch, la: old.touch.la, lb: old.touch.lb };
  const pa = place(a, touch.la), pb = place(b, touch.lb);
  const rax = pa[0] - a.q[0], ray = pa[1] - a.q[1], rbx = pb[0] - b.q[0], rby = pb[1] - b.q[1];
  const tx = -ny, ty = nx;
  const [normal, tangent] = (old?.rows ?? [row(Infinity, 0), row(Infinity, 0, 0)]) as [Row, Row];
  normal.JA = [nx, ny, rax * ny - ray * nx];
  normal.JB = [-nx, -ny, -(rbx * ny - rby * nx)];
  tangent.JA = [tx, ty, rax * ty - ray * tx];
  tangent.JB = [-tx, -ty, -(rbx * ty - rby * tx)];
  const ex = pa[0] - pb[0], ey = pa[1] - pb[1];
  normal.C0 = ex * nx + ey * ny;
  tangent.C0 = ex * tx + ey * ty;
  return {
    a, b, key: '', touch, rows: [normal, tangent], sticks: false,
    evaluate(alpha) {
      // Linear in the motion since the start of the step (Sec. 4). An overlap is repaired bit by bit (Eq. 18), a gap is left as it is.
      for (const r of this.rows) {
        r.C = (r === normal && r.C0 < 0 ? 1 : 1 - alpha) * r.C0;
        for (let i = 0; i < 3; i++) r.C += r.JA[i]! * (a.q[i]! - a.start[i]!) + r.JB[i]! * (b.q[i]! - b.start[i]!);
      }
    },
  };
}

export function place(b: Body, local: readonly [number, number]): [number, number] {
  const c = Math.cos(b.q[2]), s = Math.sin(b.q[2]);
  return [b.q[0] + c * local[0] - s * local[1], b.q[1] + s * local[0] + c * local[1]];
}

export class World {
  bodies: Body[] = [];
  /** Rods, springs and hands. */
  links: Force[] = [];
  contacts: Contact[] = [];
  params: Params;
  colors: number[] = [];
  collisions = true;

  constructor(params: Partial<Params> = {}) {
    this.params = { ...DEFAULTS, ...params };
  }

  /** Algorithm 1. */
  step(): void {
    const p = this.params, { h } = p;
    if (this.collisions) this.detect();
    const forces: Force[] = [...this.links, ...this.contacts];
    const index = new Map(this.bodies.map((b, i) => [b, i]));
    const on: Force[][] = this.bodies.map(() => []);
    const pairs: [number, number][] = [];
    for (const f of forces) {
      const i = index.get(f.a)!, j = f.b ? index.get(f.b)! : -1;
      on[i]!.push(f);
      if (j >= 0) on[j]!.push(f);
      if (j >= 0 && !f.a.fixed && !f.b!.fixed) pairs.push([i, j]);
    }
    this.colors = colorGreedily(this.bodies.length, pairs, this.colors);
    const order = this.bodies.map((_, i) => i).filter((i) => !this.bodies[i]!.fixed).sort((i, j) => this.colors[i]! - this.colors[j]! || i - j);

    for (const b of this.bodies) {
      b.start = [...b.q];
      if (b.fixed) continue;
      b.target = [b.q[0] + h * b.v[0], b.q[1] + h * b.v[1] - h * h * p.gravity, b.q[2] + h * b.v[2]];
      b.q = [...b.target];
      if (p.guess === 'adaptive') b.q[1] += h * h * p.gravity * (1 - clamp(p.gravity > 0 ? -b.lastAy / p.gravity : 0, 0, 1));
    }
    for (const f of forces) {
      const moved = [f.a, f.b].filter((b): b is Body => b !== null).map((b) => [b, b.q] as const);
      for (const [b] of moved) b.q = b.start;
      if (!('touch' in f)) {
        for (const r of f.rows) r.C0 = 0;
        f.evaluate(0);
        for (const r of f.rows) r.C0 = r.C;
      }
      for (const [b, q] of moved) b.q = q;
      for (const r of f.rows) this.warmStart(f, r);
    }

    for (let n = 0; n < p.iterations; n++) {
      for (const i of order) this.solveBody(this.bodies[i]!, on[i]!);
      for (const f of forces) this.updateDual(f);
    }

    for (const b of this.bodies) {
      if (b.fixed) continue;
      const vy = b.v[1];
      b.v = [0, 1, 2].map((i) => (b.q[i]! - b.start[i]!) / h) as Triple;
      b.lastAy = (b.v[1] - vy) / h;
    }
  }

  private alphaOf(f: Force): number {
    if (this.params.fixedStiffness !== null) return 0;
    return 'touch' in f ? this.params.contactAlpha : this.params.alpha;
  }

  /** Lines 5 and 6, Eq. 19. */
  private warmStart(f: Force, r: Row): void {
    const { gamma, kStart, h, fixedStiffness } = this.params;
    const alpha = this.alphaOf(f);
    if (fixedStiffness !== null) {
      r.k = Math.min(r.kTrue, fixedStiffness);
      r.lambda = 0;
      return;
    }
    const load = 'touch' in f ? f.rows[0]!.force / CONTACT_LOAD : (f.carries ?? 0);
    r.k = Math.min(r.kTrue, Math.max(kStart * (unit(f, r, h) + load / (h * h)), gamma * r.k), LARGEST);
    r.lambda *= alpha * gamma;
  }

  /** Lines 9 to 20: the body moves to the lowest point of its own energy while all others hold still. */
  private solveBody(b: Body, forces: readonly Force[]): void {
    const { h } = this.params;
    const turns = b.mass[2] !== Infinity;
    const f: Triple = [0, 0, 0];
    const H = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < (turns ? 3 : 2); i++) {
      const m = b.mass[i]! / (h * h);
      f[i] = -m * (b.q[i]! - b.target[i]!);
      H[i]![i] = m;
    }
    if (!turns) H[2]![2] = 1;
    for (const force of forces) {
      force.evaluate(this.alphaOf(force));
      const isA = force.a === b;
      for (const r of force.rows) {
        const push = this.push(force, r);
        const J = isA ? r.JA : r.JB, G = isA ? r.GA : r.GB;
        if (push === 0 && r.lo === 0 && !this.closes(b, r, J)) continue;
        for (let i = 0; i < (turns ? 3 : 2); i++) {
          f[i]! -= push * J[i]!;
          for (let j = 0; j < (turns ? 3 : 2); j++) H[i]![j]! += (r.k + r.damping / h) * J[i]! * J[j]!;
          H[i]![i]! += Math.abs(push) * G[i]!;
        }
      }
    }
    const d = solve3(H, f);
    for (let i = 0; i < 3; i++) b.q[i]! += d[i]!;
  }

  /** An open contact matters only if the way on would close it. */
  private closes(b: Body, r: Row, J: Triple): boolean {
    return r.C + J[0] * (b.target[0] - b.q[0]) + J[1] * (b.target[1] - b.q[1]) + J[2] * (b.target[2] - b.q[2]) > 0;
  }

  /** k C + lambda within its bounds (Eq. 13). For friction the bound is mu times the push of the contact. */
  private push(f: Force, r: Row): number {
    if ('touch' in f && r === f.rows[1]) {
      const most = Math.sqrt(f.a.mu * f.b!.mu) * f.rows[0]!.force;
      r.lo = -most;
      r.hi = most;
    }
    return clamp(r.k * r.C + (r.damping / this.params.h) * (r.C - r.C0) + r.lambda, r.lo, r.hi);
  }

  /** Lines 26 to 35: the multiplier takes over what the spring had to add, and the stiffness grows with the error that is left. */
  private updateDual(f: Force): void {
    const { beta, h, multiplier, fixedStiffness } = this.params;
    f.evaluate(this.alphaOf(f));
    for (const r of f.rows) {
      const push = this.push(f, r);
      const free = push > r.lo && push < r.hi;
      if ('touch' in f && r === f.rows[1]) (f as Contact).sticks = free && f.rows[0]!.force > 0;
      r.force = push;
      if (r.kTrue === Infinity && multiplier && fixedStiffness === null) r.lambda = push;
      if (fixedStiffness === null && free) r.k = Math.min(r.kTrue, r.k + beta * unit(f, r, h) * Math.abs(r.C), LARGEST);
    }
  }

  private detect(): void {
    const old = new Map(this.contacts.map((c) => [c.key, c]));
    this.contacts = [];
    this.bodies.forEach((a, i) => {
      for (let j = i + 1; j < this.bodies.length; j++) {
        const b = this.bodies[j]!;
        if ((a.fixed && b.fixed) || (a.group !== 0 && a.group === b.group)) continue;
        for (const touch of collide(a, b)) {
          const key = `${i}:${j}:${touch.feature}`;
          const c = contact(a, b, touch, old.get(key));
          c.key = key;
          this.contacts.push(c);
        }
      }
    });
  }
}

/** Solves H d = f for a symmetric positive definite 3x3 matrix by L D L^T. */
function solve3(H: number[][], f: Triple): Triple {
  const d0 = H[0]![0]!, l10 = H[1]![0]! / d0, l20 = H[2]![0]! / d0;
  const d1 = H[1]![1]! - l10 * l10 * d0, l21 = (H[2]![1]! - l20 * l10 * d0) / d1;
  const d2 = H[2]![2]! - l20 * l20 * d0 - l21 * l21 * d1;
  const y1 = f[1] - l10 * f[0], y2 = f[2] - l20 * f[0] - l21 * y1;
  const z = y2 / d2, y = y1 / d1 - l21 * z;
  return [f[0] / d0 - l10 * y - l20 * z, y, z];
}
