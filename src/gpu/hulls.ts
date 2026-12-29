// The records of all hulls in a world, each kept once. They lie at the end of the collider buffer, because the kernels that need them have no binding
// left (8 storage buffers), and once more in a buffer of their own for the renderer.
import { hullOf, hullRecordSize, packHull } from '../math/hull.ts';
import type { Vec3 } from '../scene/types.ts';

export class HullTable {
  /** In vec4f. */
  size = 0;
  private words = new Float32Array(0);
  private readonly places = new Map<string, number>();
  private seen = new WeakMap<readonly Vec3[], number>();

  /** Where the record of this hull begins, in vec4f from the start of the table. */
  add(points: readonly Vec3[]): number {
    let at = this.seen.get(points);
    if (at !== undefined) return at;
    const key = points.join();
    at = this.places.get(key);
    if (at === undefined) {
      const hull = hullOf(points), end = this.size + hullRecordSize(hull);
      if (4 * end > this.words.length) {
        const more = new Float32Array(Math.max(4 * end, 2 * this.words.length));
        more.set(this.words);
        this.words = more;
      }
      at = this.size;
      packHull(this.words, 4 * at, hull);
      this.size = end;
      this.places.set(key, at);
    }
    this.seen.set(points, at);
    return at;
  }

  /** How much longer the table gets with these hulls. */
  growth(hulls: Iterable<readonly Vec3[]>): number {
    const fresh = new Map<string, number>();
    for (const points of hulls) {
      if (this.seen.has(points)) continue;
      const key = points.join();
      if (!this.places.has(key) && !fresh.has(key)) fresh.set(key, hullRecordSize(hullOf(points)));
    }
    return [...fresh.values()].reduce((sum, n) => sum + n, 0);
  }

  /** Forgets all records from `size` on. */
  truncate(size: number): void {
    this.size = size;
    this.seen = new WeakMap();
    for (const [key, at] of this.places) if (at >= size) this.places.delete(key);
  }

  /** The records from `from` on. */
  data(from = 0): Float32Array<ArrayBuffer> { return this.words.slice(4 * from, 4 * this.size); }
}
