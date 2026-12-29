// Bricks laid in running bond and joined by mortar that breaks. The bricks keep colliding while they are joined, so that a joint that has broken
// leaves two solid bricks behind.

import type { SceneBuilder, JointOptions } from '../builder.ts';
import type { SceneRuntime, Vec3 } from '../types.ts';
import type { Rng } from '../../math/rng.ts';
import * as v3 from '../../math/vec.ts';
import { paint } from './common.ts';

export const BRICK = { length: 0.4, course: 0.2 } as const;
/** Between neighbours in a course, so that rounding never makes them overlap. */
const CLEAR = 0.0005;
/** Each brick is drawn this much smaller on every side than it is, which leaves a joint one can see. */
const JOINT = 0.0045;
/** Bricks shorter than this are not worth cutting: the one beside them grows instead. */
const SHORTEST = 0.13;

export type Interval = readonly [from: number, to: number];
export interface Brick { id: number; from: number; to: number; course: number }

/** Fired clay of one kiln: a few tones close to each other, and now and then a darker header. */
export function clay(b: SceneBuilder, base: Vec3): (rng: Rng) => number {
  const tone = (light: number, burnt = 0): number =>
    paint(b, v3.lerp(v3.scale(base, light), [0.3, 0.16, 0.14], burnt).map((c) => Math.min(1, c)) as Vec3, { roughness: 0.85, pattern: 2 });
  const tones = [tone(0.9), tone(0.96), tone(1), tone(1.05), tone(1.12)];
  const header = tone(0.8, 0.35);
  return (rng) => (rng.next() < 0.07 ? header : rng.pick(tones));
}

export interface MasonryOptions {
  /** For each course, from the ground up, where the wall is solid. */
  courses: readonly (readonly Interval[])[];
  depth: number;
  /** N. The bond with the ground is four times as strong. */
  strength: number;
  rng: Rng;
  tone: (rng: Rng) => number;
}

/** Lays bricks in the plane z = 0. */
export function lay(b: SceneBuilder, { courses, depth, strength, rng, tone }: MasonryOptions): Brick[] {
  // The paper breaks a joint on its force alone.
  const mortar: JointOptions = { breakForce: strength, collide: true };
  const { length, course: height } = BRICK;
  const bricks: Brick[] = [];
  let below: Brick[] = [];
  courses.forEach((intervals, course) => {
    const row: Brick[] = [];
    const y = (course + 0.5) * height;
    for (const [lo, hi] of intervals) {
      // Every other course is shifted by half a brick against one grid for the whole wall.
      const shift = course % 2 === 0 ? 0 : length / 2;
      const cuts = [lo];
      for (let x = (Math.floor((lo - shift) / length) + 1) * length + shift; x < hi - SHORTEST; x += length) if (x > lo + SHORTEST) cuts.push(x);
      cuts.push(hi);
      for (let i = 0; i + 1 < cuts.length; i++) {
        const [from, to] = [cuts[i]!, cuts[i + 1]!];
        const half: Vec3 = [(to - from) / 2 - CLEAR, height / 2, depth / 2];
        const id = b.box(half, { at: [(from + to) / 2, y, 0], density: 900, friction: 0.8, visible: false });
        b.visual(id, { type: 'box', half: [half[0] - JOINT, half[1] - JOINT, half[2] - JOINT] }, { material: tone(rng) });
        if (i > 0) b.weld(row.at(-1)!.id, id, [from, y, 0], mortar);
        if (course === 0) b.weld(b.anchorBody(), id, [(from + to) / 2, 0, 0], { ...mortar, breakForce: 4 * strength });
        for (const under of below) {
          const left = Math.max(from, under.from), right = Math.min(to, under.to);
          if (right - left > 0.05) b.weld(under.id, id, [(left + right) / 2, course * height, 0], mortar);
        }
        row.push({ id, from, to, course });
      }
    }
    bricks.push(...row);
    below = row;
  });
  return bricks;
}

/** Velocity with which something thrown from `from` passes through `to` after `seconds`. */
export const aim = (from: Vec3, to: Vec3, seconds: number, gravity = 9.81): Vec3 =>
  [(to[0] - from[0]) / seconds, (to[1] - from[1]) / seconds + (gravity * seconds) / 2, (to[2] - from[2]) / seconds];

export interface Shot { radius: number; density: number; from: Vec3; to: Vec3; seconds: number; material: Parameters<SceneRuntime['spawn']>[0]['material'] }

export function fire(rt: SceneRuntime, { radius, density, from, to, seconds, material }: Shot): void {
  rt.spawn({ shape: { type: 'sphere', radius }, pos: from, linVel: aim(from, to, seconds), density, friction: 0.6, material });
}
