// The air around surfaces that feel it (SurfaceDesc.air): the wind at a point, and what a triangle takes from it. The reference solver uses this
// as it is, the GPU as the text of a shader made from the same numbers (passes/air.ts). See docs/ARCHITECTURE.md, "Air".
import type { SceneDesc, Vec3 } from '../scene/types.ts';

export const AIR = {
  /** Drag of a plate that faces the flow. The force along its normal goes with the sine of the angle of attack. */
  pressure: 1.2,
  /** Friction along the plate, both sides. */
  friction: 0.03,
} as const;

/** Swelling and ebbing of the whole wind: share of its speed, Hz, turns. */
const GUSTS = [[0.13, 0.11, 0.07], [0.09, 0.29, 0.35]] as const;

interface Eddy { wave: Vec3; swirl: Vec3; rate: number; phase: number }

/**
 * Waves of air whose direction of motion is at right angles to the direction in which they change, so that nothing is squeezed or drawn from nowhere. Each
 * is shorter than the one before; its speed falls with the cube root of its length, as in turbulence. Together they have 0.15 of the wind's speed
 * along each axis (rms), about what blows over open grass. They travel with the wind and slowly turn over on the way.
 */
const EDDIES: readonly Eddy[] = (() => {
  const lengths = [7.9, 4.9, 3.1, 1.9, 1.2, 0.75], golden = Math.PI * (3 - Math.sqrt(5));
  const size = 0.15 * Math.sqrt(6 / lengths.reduce((sum, l) => sum + l ** (2 / 3), 0));
  return lengths.map((length, i) => {
    // Directions spread over the sphere; the long waves lie nearly level, as the ground makes them.
    const y = 0.75 * (((i * 0.618 + 0.1) % 1) * 2 - 1) * (i / 5), level = Math.sqrt(1 - y * y), turn = golden * i + 0.4;
    const [kx, ky, kz] = [level * Math.cos(turn), y, level * Math.sin(turn)], roll = 2.4 * i + 0.7;
    // Two unit vectors across: (-kz, 0, kx) / level and its product with the direction of the wave.
    const a: Vec3 = [-kz / level, 0, kx / level], b: Vec3 = [ky * a[2], kz * a[0] - kx * a[2], -ky * a[0]];
    const speed = size * length ** (1 / 3), swirl = [0, 1, 2].map((c) => speed * (Math.cos(roll) * a[c]! + Math.sin(roll) * b[c]!)) as Vec3;
    return { wave: [kx / length, ky / length, kz / length], swirl, rate: 0.12 * length ** (-2 / 3), phase: (i * 0.618 + 0.07) % 1 };
  });
})();

const wave = (turns: number): number => Math.sin(2 * Math.PI * (turns - Math.floor(turns)));

/** The wind at x, y, z. `drift` is how far it has carried the air since the world began. */
export function windAt(x: number, y: number, z: number, wind: Vec3, drift: Vec3, time: number, out: Float64Array): void {
  const speed = Math.hypot(...wind);
  out.fill(0);
  if (speed === 0) return;
  let swell = 1;
  for (const [share, rate, phase] of GUSTS) swell += share * wave(rate * time + phase);
  for (let c = 0; c < 3; c++) out[c] = wind[c]! * swell;
  for (const { wave: k, swirl, rate, phase } of EDDIES) {
    const s = speed * wave(k[0] * (x - drift[0]) + k[1] * (y - drift[1]) + k[2] * (z - drift[2]) + rate * time + phase);
    for (let c = 0; c < 3; c++) out[c]! += s * swirl[c]!;
  }
}

/** windAt() in WGSL, for the wind, drift and time of `params`. */
export function windShader(): string {
  const f = (x: number): string => x.toFixed(7), v = (a: Vec3): string => `vec3f(${a.map(f).join(', ')})`;
  return `fn wave(turns: f32) -> f32 { return sin(6.2831853 * fract(turns)); }
fn windAt(x: vec3f) -> vec3f {
  let p = x - params.drift;
  let t = params.time;
  let swell = 1.0${GUSTS.map(([share, rate, phase]) => ` + ${f(share)} * wave(${f(rate)} * t + ${f(phase)})`).join('')};
  let eddies = ${EDDIES.map((e) => `${v(e.swirl)} * wave(dot(${v(e.wave)}, p) + ${f(e.rate)} * t + ${f(e.phase)})`).join('\n    + ')};
  return params.wind * swell + length(params.wind) * eddies;
}`;
}

/** One triangle of a surface that feels the air. */
export interface AirTriangle {
  bodies: [number, number, number];
  /** Springs that tear it, 0xffffffff for none. */
  tears: [number, number, number];
  /**
   * kg. The most of its vertices' mass that the air may take along with this triangle. Every vertex shares its mass out equally among its triangles, and the
   * triangle has three times the least of the three shares. An impulse of no more than `held` times the relative velocity, a third to each vertex,
   * can then never turn the motion against the air around, whatever the other triangles do.
   */
  held: number;
}

export function airTriangles(scene: Pick<SceneDesc, 'bodies' | 'surfaces'>): AirTriangle[] {
  const list: AirTriangle[] = [], count = new Map<number, number>();
  const moves = (body: number): boolean => scene.bodies[body]!.motion === 'dynamic';
  for (const { air, triangles, tearSprings } of scene.surfaces) {
    if (!air) continue;
    for (let t = 0; t < triangles.length; t += 3) {
      const at = (words: Uint32Array): [number, number, number] => [words[t]!, words[t + 1]!, words[t + 2]!], bodies = at(triangles);
      if (new Set(bodies).size < 3 || !bodies.some(moves)) continue;
      for (const b of bodies) count.set(b, (count.get(b) ?? 0) + 1);
      list.push({ bodies, tears: tearSprings ? at(tearSprings) : [0xffffffff, 0xffffffff, 0xffffffff], held: 0 });
    }
  }
  for (const t of list) t.held = 3 * Math.min(...t.bodies.filter(moves).map((b) => scene.bodies[b]!.mass / count.get(b)!));
  return list;
}
