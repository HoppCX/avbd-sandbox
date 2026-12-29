// Measurements. Constraint errors are taken from the poses with the same code for every solver, never from a solver's own books.
import type { Bodies } from '../cpu/bodies.ts';
import type { JointDesc, SceneDesc, SpringDesc, Vec3 } from '../scene/types.ts';
import { formatLength, formatValue, lengthUnit, type Unit } from '../ui/format.ts';
import type { LabSolver, MetricDef } from './types.ts';

export interface LinkErrors {
  /** Metres. */
  max: number;
  sum: number;
  /** Links measured: hard and not broken. */
  count: number;
}

const va = new Float64Array(3), vb = new Float64Array(3);

/** World position of a point fixed to a body. */
export function pointOf(bodies: Bodies, body: number, local: Readonly<Vec3>, out: Float64Array): void {
  const { x, q } = bodies;
  const i = 3 * body, k = 4 * body;
  const qx = q[k]!, qy = q[k + 1]!, qz = q[k + 2]!, qw = q[k + 3]!;
  const tx = 2 * (qy * local[2] - qz * local[1]), ty = 2 * (qz * local[0] - qx * local[2]), tz = 2 * (qx * local[1] - qy * local[0]);
  out[0] = x[i]! + local[0] + qw * tx + qy * tz - qz * ty;
  out[1] = x[i + 1]! + local[1] + qw * ty + qz * tx - qx * tz;
  out[2] = x[i + 2]! + local[2] + qw * tz + qx * ty - qy * tx;
}

/** Distance between the anchors of a joint, without the axes along which it may slide. */
export function jointGap(bodies: Bodies, j: JointDesc): number {
  pointOf(bodies, j.bodyA, j.anchorA, va);
  pointOf(bodies, j.bodyB, j.anchorB, vb);
  const d: Vec3 = [va[0]! - vb[0]!, va[1]! - vb[1]!, va[2]! - vb[2]!];
  if (!j.linear.includes(false)) return Math.hypot(...d);
  // Into the joint frame: rotate by the inverse of qA * frameA.
  const into = (q: ArrayLike<number>, at: number): void => {
    const x = -q[at]!, y = -q[at + 1]!, z = -q[at + 2]!, w = q[at + 3]!;
    const tx = 2 * (y * d[2] - z * d[1]), ty = 2 * (z * d[0] - x * d[2]), tz = 2 * (x * d[1] - y * d[0]);
    d[0] += w * tx + y * tz - z * ty; d[1] += w * ty + z * tx - x * tz; d[2] += w * tz + x * ty - y * tx;
  };
  into(bodies.q, 4 * j.bodyA);
  into(j.frameA, 0);
  return Math.hypot(...j.linear.map((locked, k) => (locked ? d[k]! : 0)));
}

/** Length of a spring, rope or rod. */
function linkLength(bodies: Bodies, s: SpringDesc): number {
  pointOf(bodies, s.bodyA, s.anchorA, va);
  pointOf(bodies, s.bodyB, s.anchorB, vb);
  return Math.hypot(va[0]! - vb[0]!, va[1]! - vb[1]!, va[2]! - vb[2]!);
}

/** How far a rope is overstretched, or a rod is off its length. */
function linkGap(bodies: Bodies, s: SpringDesc): number {
  const excess = linkLength(bodies, s) - s.rest;
  return s.mode === 'rope' ? Math.max(0, excess) : Math.abs(excess);
}

/** Error of all hard links. Springs and joints of finite stiffness are meant to give, so they do not count. */
export function measureLinks(solver: LabSolver, scene: Pick<SceneDesc, 'joints' | 'springs'>, out: LinkErrors): void {
  out.max = out.sum = out.count = 0;
  const add = (e: number): void => { out.max = Math.max(out.max, e); out.sum += e; out.count++; };
  scene.joints.forEach((j, i) => { if (j.linearStiffness === Infinity && !solver.isJointBroken(i)) add(jointGap(solver.bodies, j)); });
  scene.springs.forEach((s, i) => { if (s.mode !== 'spring' && !solver.isSpringBroken(i)) add(linkGap(solver.bodies, s)); });
}

/** Length of a chain of rigid links, from the first joint to the last. */
function chainLength(joints: readonly JointDesc[], chain: readonly number[]): number {
  let length = 0;
  for (let i = 0; i + 1 < chain.length; i++) {
    const a = joints[chain[i]!]!, b = joints[chain[i + 1]!]!;
    const shared = [a.bodyA, a.bodyB].find((x) => x === b.bodyA || x === b.bodyB);
    if (shared === undefined) throw new Error(`Joints ${chain[i]} and ${chain[i + 1]} are not neighbours in a chain.`);
    const from = a.bodyA === shared ? a.anchorA : a.anchorB, to = b.bodyA === shared ? b.anchorA : b.anchorB;
    length += Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]);
  }
  return length;
}

export type Gauge = (solver: LabSolver, links: Readonly<LinkErrors>) => number;

/** Prepares a metric for one variant. Mistakes in a figure's definition surface here, when it is loaded. */
export function createGauge(def: MetricDef, scene: Pick<SceneDesc, 'bodies' | 'joints' | 'springs'>, marks: Readonly<Record<string, readonly number[]>>): Gauge {
  const marked = (name: string, atLeast: number, limit: number): readonly number[] => {
    const list = marks[name];
    if (!list || list.length < atLeast) throw new Error(`The metric "${def.kind}" needs a mark "${name}" with at least ${atLeast} ${atLeast === 1 ? 'entry' : 'entries'}.`);
    if (list.some((i) => !(i >= 0 && i < limit))) throw new Error(`The mark "${name}" points outside the scene.`);
    return list;
  };
  switch (def.kind) {
    case 'constraint':
      if (def.stat === 'max') return (_, links) => links.max;
      if (def.stat === 'sum') return (_, links) => links.sum;
      return (_, links) => (links.count > 0 ? links.sum / links.count : 0);
    case 'stretch': {
      const chain = marked(def.of, 2, scene.joints.length);
      const rest = chainLength(scene.joints, chain);
      return (solver) => {
        let gained = 0;
        for (const j of chain) gained += jointGap(solver.bodies, scene.joints[j]!);
        return (100 * gained) / rest;
      };
    }
    case 'penetration':
      return (solver) => Math.max(0, solver.maxPenetration());
    case 'position': {
      const bodies = marked(def.of, 1, scene.bodies.length), axis = { x: 0, y: 1, z: 2 }[def.axis];
      return ({ bodies: { x } }) => bodies.reduce((least, b) => Math.min(least, x[3 * b + axis]!), Infinity);
    }
    case 'drop': {
      const body = marked(def.of, 1, scene.bodies.length)[0]!, start = scene.bodies[body]!.pos[1];
      return (solver) => start - solver.bodies.x[3 * body + 1]!;
    }
    case 'travel': {
      const bodies = marked(def.of, 1, scene.bodies.length);
      const start = bodies.map((b) => scene.bodies[b]!.pos);
      return ({ bodies: { x } }) =>
        bodies.reduce((sum, b, i) => sum + Math.hypot(x[3 * b]! - start[i]![0], x[3 * b + 2]! - start[i]![2]), 0) / bodies.length;
    }
    case 'extension': {
      const spring = scene.springs[marked(def.of, 1, scene.springs.length)[0]!]!;
      return ({ bodies }) => linkLength(bodies, spring) - spring.rest;
    }
  }
}

/** A value of the metric as text with its unit: "212 %", "3.4 mm". */
export function formatMetric(def: MetricDef, value: number, unit?: Unit): string {
  if (!Number.isFinite(value)) return '\u2013';
  if (def.kind === 'stretch') return `${formatValue(Number(value.toPrecision(value >= 100 ? 3 : 2)))} %`;
  const rounded = Number(value.toPrecision(3));
  return unit && Math.abs(rounded * unit.factor) < 1000 ? `${formatValue(rounded * unit.factor)} ${unit.label}` : formatLength(rounded);
}

/** The unit that suits most of these lengths, so that numbers to be compared share one. Half a metre is still metres. */
export function sharedUnit(metres: readonly number[]): Unit {
  const sorted = metres.filter((v) => Number.isFinite(v)).map(Math.abs).sort((a, b) => a - b);
  return lengthUnit(2 * (sorted[sorted.length >> 1] ?? 0));
}

export const sameMetric = (a: MetricDef, b: MetricDef): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Translational and rotational kinetic energy of the dynamic bodies, joules. */
export function kineticEnergy(b: Bodies): number {
  let twice = 0;
  for (let i = 0; i < b.count; i++) {
    const m = b.mass[i]!;
    if (m === 0) continue;
    const o = 3 * i, k = 4 * i;
    twice += m * (b.v[o]! ** 2 + b.v[o + 1]! ** 2 + b.v[o + 2]! ** 2);
    if (b.meanInertia[i] === 0) continue;
    // Angular velocity in the body frame, where the inertia is diagonal.
    const x = -b.q[k]!, y = -b.q[k + 1]!, z = -b.q[k + 2]!, w = b.q[k + 3]!;
    const wx = b.w[o]!, wy = b.w[o + 1]!, wz = b.w[o + 2]!;
    const tx = 2 * (y * wz - z * wy), ty = 2 * (z * wx - x * wz), tz = 2 * (x * wy - y * wx);
    twice += b.inertia[o]! * (wx + w * tx + y * tz - z * ty) ** 2 + b.inertia[o + 1]! * (wy + w * ty + z * tx - x * tz) ** 2
      + b.inertia[o + 2]! * (wz + w * tz + x * ty - y * tx) ** 2;
  }
  return twice / 2;
}
