// What the tools draw into the scene: lines, rings and outlines, collected anew for every frame.
import { hullOf } from '../math/hull.ts';
import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';
import type { GizmoLine, GizmoSphere } from '../render/types.ts';
import type { Quat, SpawnSpec, Vec3 } from '../scene/types.ts';

type Style = Partial<Pick<GizmoLine, 'alpha' | 'dash' | 'bodyA' | 'bodyB'>>;

/** Pieces of a full circle. */
const ROUND = 48;

export class Gizmos {
  readonly lines: GizmoLine[] = [];
  readonly spheres: GizmoSphere[] = [];

  clear(): void {
    this.lines.length = 0;
    this.spheres.length = 0;
  }

  line(a: Vec3, b: Vec3, color: Vec3, width: number, style: Style = {}): void { this.lines.push({ a, b, color, width, ...style }); }

  /** A disc of so many pixels, on a body if one is given: `at` is then in its frame. */
  dot(at: Vec3, color: Vec3, width: number, body?: number, alpha?: number): void { this.lines.push({ a: at, b: at, color, width, alpha, bodyA: body, bodyB: body }); }

  sphere(center: Vec3, radius: number, color: Vec3, alpha: number): void { this.spheres.push({ center, radius, color, alpha }); }

  path(points: readonly Vec3[], color: Vec3, width: number, style: Style = {}): void {
    for (let i = 1; i < points.length; i++) this.line(points[i - 1]!, points[i]!, color, width, style);
  }

  /** Part of a circle around `center`, from the unit vector u towards v. */
  arc(center: Vec3, u: Vec3, v: Vec3, radius: number, turn: number, color: Vec3, width: number, style: Style = {}): void {
    const pieces = Math.max(3, Math.ceil((Math.abs(turn) / (2 * Math.PI)) * ROUND));
    const point = (i: number): Vec3 => {
      const angle = (turn * i) / pieces;
      return v3.addScaled(v3.addScaled(center, u, radius * Math.cos(angle)), v, radius * Math.sin(angle));
    };
    for (let i = 0; i < pieces; i++) this.line(point(i), point(i + 1), color, width, style);
  }

  ring(center: Vec3, normal: Vec3, radius: number, color: Vec3, width: number, style: Style = {}): void {
    const u = v3.anyPerpendicular(normal);
    this.arc(center, u, v3.cross(normal, u), radius, 2 * Math.PI, color, width, style);
  }

  /** The outline of a body that is not there yet. */
  outline(shape: SpawnSpec['shape'], pos: Vec3, rot: Quat, color: Vec3, width: number, alpha: number): void {
    const axes = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map((e) => quat.rotate(rot, e)) as [Vec3, Vec3, Vec3], [x, y, z] = axes, style = { alpha };
    if (shape.type === 'box') {
      for (let axis = 0; axis < 3; axis++) {
        const [i, j] = [(axis + 1) % 3, (axis + 2) % 3];
        for (let corner = 0; corner < 4; corner++) {
          const at = v3.addScaled(v3.addScaled(pos, axes[i]!, corner & 1 ? shape.half[i]! : -shape.half[i]!), axes[j]!, corner & 2 ? shape.half[j]! : -shape.half[j]!);
          this.line(v3.addScaled(at, axes[axis]!, -shape.half[axis]!), v3.addScaled(at, axes[axis]!, shape.half[axis]!), color, width, style);
        }
      }
      return;
    }
    if (shape.type === 'hull') {
      const { vertices, edges } = hullOf(shape.points), at = vertices.map((p) => v3.add(pos, quat.rotate(rot, p)));
      for (const { a, b } of edges) this.line(at[a]!, at[b]!, color, width, style);
      return;
    }
    if (shape.type === 'cylinder') {
      const { radius, halfLength } = shape;
      for (const end of [-halfLength, halfLength]) this.arc(v3.addScaled(pos, y, end), x, z, radius, 2 * Math.PI, color, width, style);
      for (const side of [x, z, v3.neg(x), v3.neg(z)]) {
        const at = v3.addScaled(pos, side, radius);
        this.line(v3.addScaled(at, y, -halfLength), v3.addScaled(at, y, halfLength), color, width, style);
      }
      return;
    }
    const { radius } = shape, half = shape.type === 'capsule' ? shape.halfLength : 0;
    for (const end of half > 0 ? [-half, half] : [0]) this.arc(v3.addScaled(pos, y, end), x, z, radius, 2 * Math.PI, color, width, style);
    for (const side of [x, z]) {
      this.arc(v3.addScaled(pos, y, half), side, y, radius, Math.PI, color, width, style);
      this.arc(v3.addScaled(pos, y, -half), side, v3.neg(y), radius, Math.PI, color, width, style);
      if (half > 0) for (const s of [-radius, radius]) this.line(v3.addScaled(v3.addScaled(pos, side, s), y, -half), v3.addScaled(v3.addScaled(pos, side, s), y, half), color, width, style);
    }
  }
}
