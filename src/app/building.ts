// Where a new piece comes to lie. Pieces align with what is under the pointer and move in steps of half their own size, so walls and towers come out
// straight without anybody aiming.
import { hullReach } from '../math/hull.ts';
import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';
import type { ColliderDesc, Quat, SpawnSpec, Vec3 } from '../scene/types.ts';
import type { PickHit } from '../sim/types.ts';
import type { Ray } from './camera.ts';
import type { ToolOptions } from './state.ts';

export type Solid = SpawnSpec['shape'];
export interface Place { pos: Vec3; rot: Quat }

/** The most pieces in one row. */
export const LONGEST_ROW = 40;

/** Proportions of the ready-made pieces, the largest being 1. */
const HALF: Readonly<Record<'box' | 'brick' | 'plank' | 'plate', Vec3>> = {
  box: [0.5, 0.5, 0.5], brick: [0.5, 0.17, 0.25], plank: [0.5, 0.04, 0.1], plate: [0.5, 0.04, 0.5],
};

export function solidOf({ shape, size, copy }: ToolOptions['spawn']): Solid {
  if (copy) return scaled(copy.shape, size / copy.size);
  switch (shape) {
    case 'sphere': return { type: 'sphere', radius: size / 2 };
    case 'capsule': return { type: 'capsule', radius: size * 0.225, halfLength: size * 0.275 };
    default: return { type: 'box', half: v3.scale(HALF[shape], size) };
  }
}

function scaled(s: Solid, by: number): Solid {
  switch (s.type) {
    case 'box': return { type: 'box', half: v3.scale(s.half, by) };
    case 'sphere': return { type: 'sphere', radius: s.radius * by };
    case 'capsule': case 'cylinder': return { type: s.type, radius: s.radius * by, halfLength: s.halfLength * by };
    case 'hull': return { type: 'hull', points: s.points.map((p) => v3.scale(p, by)) };
  }
}

/** Where a body has to be for one of its colliders to be at `place`. */
export function bodyAt(place: Place, collider: ColliderDesc): Place {
  const rot = quat.normalize(quat.mul(place.rot, quat.conj(collider.rot)));
  return { rot, pos: v3.sub(place.pos, quat.rotate(rot, collider.pos)) };
}

export function extentOfSolid(s: Solid): number {
  switch (s.type) {
    case 'box': return 2 * Math.max(...s.half);
    case 'sphere': return 2 * s.radius;
    case 'capsule': return 2 * (s.radius + s.halfLength);
    case 'cylinder': return 2 * Math.max(s.radius, s.halfLength);
    case 'hull': return 2 * Math.max(...hullReach(s.points));
  }
}

/** How far a solid reaches from its centre in the direction of a unit vector. */
export function reach(s: Solid, rot: Quat, direction: Vec3): number {
  const d = quat.rotateInv(rot, direction);
  switch (s.type) {
    case 'sphere': return s.radius;
    case 'capsule': return s.radius + Math.abs(d[1]) * s.halfLength;
    case 'cylinder': return s.radius * Math.hypot(d[0], d[2]) + Math.abs(d[1]) * s.halfLength;
    case 'box': return Math.abs(d[0]) * s.half[0] + Math.abs(d[1]) * s.half[1] + Math.abs(d[2]) * s.half[2];
    case 'hull': return s.points.reduce((most, p) => Math.max(most, v3.dot(p, d)), 0);
  }
}

/** A flat surface with directions of its own. */
interface Ground {
  /** Upright, and along its edges. */
  align: Quat;
  /** Two directions in the surface, and how far it reaches from `centre` along each. */
  axes: readonly [Vec3, Vec3];
  half: readonly [number, number];
  centre: Vec3;
}

const UP: Vec3 = [0, 1, 0];
const largest = (axes: readonly Vec3[], along: Vec3): number => axes.reduce((best, a, i) => (Math.abs(v3.dot(a, along)) > Math.abs(v3.dot(axes[best]!, along)) + 1e-6 ? i : best), 0);
const facing = (a: Vec3, along: Vec3): Vec3 => (v3.dot(a, along) < 0 ? v3.neg(a) : a);

/** Null for what is round, where there is nothing to align with. */
function groundOf(hit: PickHit, collider: ColliderDesc | null): Ground | null {
  if (!collider) {
    if (hit.collider < 0) return null;
    // A plane has no edges. Its steps count from the middle of the world.
    const n = hit.normal, x = v3.normalize(v3.sub([1, 0, 0], v3.scale(n, n[0])), [0, 0, 1]), z = v3.cross(x, n);
    return { align: quat.fromBasis(x, n, z), axes: [x, z], half: [Infinity, Infinity], centre: [0, 0, 0] };
  }
  const { shape } = collider;
  if (shape.type !== 'box' || !hit.rotation) return null;
  const turn = quat.mul(hit.rotation, collider.rot);
  const axes = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map((e) => quat.rotate(turn, e));
  // Of all the ways in which a box lies along another one, the one closest to upright.
  const y = largest(axes, UP), others = [0, 1, 2].filter((i) => i !== y), x = others[largest(others.map((i) => axes[i]!), [1, 0, 0])]!;
  const up = facing(axes[y]!, UP), side = facing(axes[x]!, [1, 0, 0]);
  const face = largest(axes, hit.normal), [i, j] = [0, 1, 2].filter((k) => k !== face) as [number, number];
  const body = v3.sub(hit.point, quat.rotate(hit.rotation, hit.local));
  return {
    align: quat.fromBasis(side, up, v3.cross(side, up)), axes: [axes[i]!, axes[j]!], half: [shape.half[i]!, shape.half[j]!],
    centre: v3.add(body, quat.rotate(hit.rotation, collider.pos)),
  };
}

/** The nearest of: the middle, steps of half the piece from there, flush with an edge, centred on an edge. */
function step(at: number, piece: number, half: number): number {
  const marks = [Math.round(at / piece) * piece];
  if (Number.isFinite(half)) marks.push(half - piece, piece - half, half, -half);
  return marks.reduce((best, m) => (Math.abs(m - at) < Math.abs(best - at) ? m : best));
}

/**
 * On top of what was hit, or against its side. `turn` is how the piece has been turned from its usual position. `free` leaves it exactly where the
 * pointer is.
 */
export function placeOn(hit: PickHit, collider: ColliderDesc | null, solid: Solid, turn: Quat, free = false): Place {
  const ground = groundOf(hit, collider), rot = quat.normalize(quat.mul(ground?.align ?? quat.identity(), turn));
  let { point } = hit;
  if (ground && !free) {
    ground.axes.forEach((axis, i) => {
      const at = v3.dot(v3.sub(point, ground.centre), axis);
      point = v3.addScaled(point, axis, step(at, reach(solid, rot, axis), ground.half[i]!) - at);
    });
  }
  return { pos: v3.addScaled(point, hit.normal, reach(solid, rot, hit.normal)), rot };
}

/**
 * A row of touching pieces from the first one towards the pointer: along the surface, or upwards from it, whichever is closest to where the pointer
 * is on the screen.
 */
export function rowTowards(first: Place, solid: Solid, hit: PickHit, collider: ColliderDesc | null, ray: Ray): Place[] {
  const axes = groundOf(hit, collider)?.axes ?? [];
  let row = { away: Infinity, axis: UP, along: 0 };
  for (const axis of [...axes, hit.normal]) {
    // The point of the line through the first piece that the pointer passes most closely.
    const across = v3.dot(axis, ray.direction), from = v3.sub(ray.origin, first.pos), slant = 1 - across * across;
    if (slant < 1e-6) continue;
    const along = (v3.dot(from, axis) - across * v3.dot(from, ray.direction)) / slant, seen = along * across - v3.dot(from, ray.direction);
    if (seen <= 0) continue;
    const away = v3.distance(v3.addScaled(first.pos, axis, along), v3.addScaled(ray.origin, ray.direction, seen)) / seen;
    if (away < row.away) row = { away, axis, along };
  }
  const length = 2 * reach(solid, first.rot, row.axis), downwards = row.axis === hit.normal && row.along < 0;
  const more = downwards ? 0 : Math.min(LONGEST_ROW - 1, Math.floor(Math.abs(row.along) / length + 0.5));
  return Array.from({ length: more + 1 }, (_, i) => ({ pos: v3.addScaled(first.pos, row.axis, Math.sign(row.along) * i * length), rot: first.rot }));
}
