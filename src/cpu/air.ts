import type { SceneDesc, SolverParams, Vec3 } from '../scene/types.ts';
import { AIR, airTriangles, windAt, type AirTriangle } from '../sim/air.ts';
import { DYNAMIC, type Bodies } from './bodies.ts';

/** Drag and lift on the surfaces that feel the air, as a change of velocity before a substep. The same as src/gpu/wgsl/late/air.wgsl. */
export class Air {
  private readonly triangles: readonly AirTriangle[];
  private readonly bodies: Bodies;
  private readonly springs: readonly { broken: boolean }[];
  private readonly pushes: Float64Array;
  /** How far the wind has carried the air since the world began. */
  private readonly drift: Vec3 = [0, 0, 0];

  private constructor(triangles: readonly AirTriangle[], bodies: Bodies, springs: readonly { broken: boolean }[]) {
    this.triangles = triangles;
    this.bodies = bodies;
    this.springs = springs;
    this.pushes = new Float64Array(3 * triangles.length);
  }

  /** Null for a scene in which nothing feels it. */
  static of(scene: SceneDesc, bodies: Bodies, springs: readonly { broken: boolean }[]): Air | null {
    const triangles = airTriangles(scene);
    return triangles.length > 0 ? new Air(triangles, bodies, springs) : null;
  }

  /** At the start of a tick. */
  carry(wind: Vec3, dt: number): void { for (let c = 0; c < 3; c++) this.drift[c] += wind[c] * dt; }

  blow(params: SolverParams, h: number, time: number): void {
    const { triangles, pushes, drift, springs } = this, { x, v, vPrev, mass, flags } = this.bodies, { wind, airDensity } = params;
    if (airDensity === 0) return;
    const u = new Float64Array(3);
    // All of them feel the same moment, so the order of the triangles does not matter.
    triangles.forEach(({ bodies: [i, j, k], tears, held }, t) => {
      pushes.fill(0, 3 * t, 3 * t + 3);
      if (tears.some((s) => springs[s]?.broken)) return;
      const a = 3 * i, b = 3 * j, c = 3 * k;
      const px = x[b] - x[a], py = x[b + 1] - x[a + 1], pz = x[b + 2] - x[a + 2], qx = x[c] - x[a], qy = x[c + 1] - x[a + 1], qz = x[c + 2] - x[a + 2];
      const nx = py * qz - pz * qy, ny = pz * qx - px * qz, nz = px * qy - py * qx, twice = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (twice < 1e-12) return;
      windAt((x[a] + x[b] + x[c]) / 3, (x[a + 1] + x[b + 1] + x[c + 1]) / 3, (x[a + 2] + x[b + 2] + x[c + 2]) / 3, wind, drift, time, u);
      for (let r = 0; r < 3; r++) u[r] -= (v[a + r] + v[b + r] + v[c + r]) / 3;
      const along = (u[0] * nx + u[1] * ny + u[2] * nz) / twice;
      const flow = 0.25 * airDensity * twice * Math.sqrt(u[0] * u[0] + u[1] * u[1] + u[2] * u[2]) * h;
      const across = Math.min(held, AIR.friction * flow), more = ((Math.min(held, AIR.pressure * flow) - across) * along) / twice;
      pushes[3 * t] = across * u[0] + more * nx;
      pushes[3 * t + 1] = across * u[1] + more * ny;
      pushes[3 * t + 2] = across * u[2] + more * nz;
    });
    triangles.forEach(({ bodies }, t) => {
      for (const i of bodies) {
        if (!(flags[i] & DYNAMIC)) continue;
        for (let r = 0; r < 3; r++) {
          const change = pushes[3 * t + r] / (3 * mass[i]);
          v[3 * i + r] += change;
          // The initial guess reads from the difference of the two how far the solver let the body fall. The air is no part of that.
          vPrev[3 * i + r] += change;
        }
      }
    });
  }
}
