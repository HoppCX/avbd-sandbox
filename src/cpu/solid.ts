// What the contact generators take and what they give.
import type { Hull } from '../math/hull.ts';

export const SOLID_BOX = 0;
export const SOLID_SPHERE = 1;
export const SOLID_CAPSULE = 2;
/** Half space y <= 0 of its own frame. */
export const SOLID_PLANE = 3;
/** Around local Y, with flat caps. This one and the hull are the business of convex.ts. */
export const SOLID_CYLINDER = 4;
export const SOLID_HULL = 5;
export type SolidKind = typeof SOLID_BOX | typeof SOLID_SPHERE | typeof SOLID_CAPSULE | typeof SOLID_PLANE | typeof SOLID_CYLINDER | typeof SOLID_HULL;

/** A collision shape placed in the world. */
export interface Solid {
  kind: SolidKind;
  /** World position of the shape's centre. */
  p: Float64Array;
  /** World rotation, row-major; column i is local axis i. */
  R: Float64Array;
  /** Box half extents; for a capsule, half[1] is the half length of its core segment (local Y), for a cylinder that of the whole. */
  half: Float64Array;
  /** Sphere, capsule and cylinder radius. */
  radius: number;
  /** Corners, faces and edges of a hull, in its own frame. */
  hull?: Hull;
}

export const MAX_CONTACTS = 4;

export class ContactSet {
  count = 0;
  /** Gap between the shapes along n, negative if they overlap. Known even if no contact point is left after clipping; Infinity beyond the margin. */
  gap = Infinity;
  readonly n = new Float64Array(3);
  readonly pA = new Float64Array(3 * MAX_CONTACTS);
  readonly pB = new Float64Array(3 * MAX_CONTACTS);
  readonly depth = new Float64Array(MAX_CONTACTS);
  readonly feature = new Uint32Array(MAX_CONTACTS);

  setNormal(x: number, y: number, z: number): void {
    this.n[0] = x;
    this.n[1] = y;
    this.n[2] = z;
  }

  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, feature: number): void {
    const i = this.count++;
    const o = 3 * i;
    const { n, pA, pB } = this;
    pA[o] = ax;
    pA[o + 1] = ay;
    pA[o + 2] = az;
    pB[o] = bx;
    pB[o + 1] = by;
    pB[o + 2] = bz;
    this.depth[i] = n[0] * (ax - bx) + n[1] * (ay - by) + n[2] * (az - bz);
    this.feature[i] = feature;
  }

  /** Exchanges the roles of A and B. */
  flip(): void {
    const { n, pA, pB } = this;
    n[0] = -n[0];
    n[1] = -n[1];
    n[2] = -n[2];
    for (let i = 0; i < 3 * this.count; i++) {
      const t = pA[i];
      pA[i] = pB[i];
      pB[i] = t;
    }
  }
}
