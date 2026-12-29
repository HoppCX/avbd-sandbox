// The short answers of the tools: a ring drawn where something was done and gone within half a second. Real time, so that they also play while the world
// stands still.
import * as v3 from '../math/vec.ts';
import type { Vec3 } from '../scene/types.ts';
import type { Gizmos } from './gizmos.ts';
import type { Deed } from './tools.ts';

type Marked = Exclude<Deed['kind'], 'grab' | 'release' | 'cut'>;

/** Radius at the beginning and in the end as shares of the deed's own, how long it takes in seconds, and the first width of the line in pixels. */
const STYLES: Record<Marked, { from: number; to: number; life: number; width: number }> = {
  blast: { from: 0.1, to: 1, life: 0.55, width: 5 },
  throw: { from: 1, to: 0.35, life: 0.3, width: 2.5 },
  spawn: { from: 1.8, to: 1, life: 0.3, width: 2.5 },
  remove: { from: 1, to: 0.15, life: 0.35, width: 3 },
  link: { from: 0.2, to: 1, life: 0.3, width: 3 },
};

export class Marks {
  private live: { kind: Marked; at: Vec3; normal: Vec3; radius: number; age: number }[] = [];

  /** `still` tells whether the visitor wants less motion. The rings then only fade. */
  constructor(private readonly still: () => boolean) {}

  add({ kind, at, normal = [0, 1, 0], radius }: Deed): void {
    if (kind === 'grab' || kind === 'release' || kind === 'cut') return;
    // A little off the surface, which would cover half of the line otherwise.
    this.live.push({ kind, at: v3.addScaled(at, normal, 0.01 * radius), normal, radius, age: 0 });
  }

  clear(): void { this.live = []; }

  /** Adds what is to be seen now and moves on by `dt` seconds. */
  draw(gizmos: Gizmos, dt: number, color: Vec3): void {
    this.live = this.live.filter((m) => m.age < STYLES[m.kind].life);
    for (const m of this.live) {
      const { from, to, life, width } = STYLES[m.kind], left = 1 - m.age / life, grown = this.still() ? 1 : 1 - left ** 3;
      gizmos.ring(m.at, m.normal, m.radius * (from + (to - from) * grown), color, Math.max(1, width * left), { alpha: Math.min(1, 1.6 * left) });
      m.age += dt;
    }
    // The ball that showed how far a blast would reach has done its duty.
    if (this.live.some((m) => m.kind === 'blast')) gizmos.spheres.length = 0;
  }
}
