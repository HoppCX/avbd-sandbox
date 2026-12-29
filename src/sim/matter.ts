// What things are made of, as far as dust and sound care. Scenes only say how a body looks and how dense it is, which is enough to tell.
import { hullMass, hullOf } from '../math/hull.ts';
import type { MaterialDesc, SceneDesc } from '../scene/types.ts';

/** The index is the code that the shaders know (wgsl/impact.wgsl). */
export const MATTERS = ['none', 'wood', 'brick', 'stone', 'metal', 'rubber', 'card', 'cloth', 'jelly', 'floor'] as const;
export type Matter = (typeof MATTERS)[number];
export const matterCode = (m: Matter): number => MATTERS.indexOf(m);

const METALLIC = 0.3;
const BY_PATTERN: Partial<Record<number, Matter>> = { 1: 'wood', 2: 'brick', 3: 'stone' };

/** `density` in kg/m^3, or null for bodies that do not move and therefore have none. */
export function matterOf(look: MaterialDesc, density: number | null): Matter {
  if ((look.metalness ?? 0) >= METALLIC) return 'metal';
  const told = BY_PATTERN[look.pattern ?? 0];
  if (told) return told;
  if (density === null || density >= 1500) return 'stone';
  if (look.pattern === 5) return 'rubber';
  return density < 300 ? 'card' : density < 900 ? 'wood' : 'rubber';
}

export interface BodyMatter { matter: Matter; /** Index into scene.materials, or -1. */ material: number }

const volumeOf = (s: SceneDesc['visuals'][number]['shape']): number => {
  switch (s.type) {
    case 'box': return 8 * s.half[0] * s.half[1] * s.half[2];
    case 'sphere': return (4 / 3) * Math.PI * s.radius ** 3;
    case 'capsule': return Math.PI * s.radius ** 2 * (2 * s.halfLength + (4 / 3) * s.radius);
    case 'cylinder': return 2 * Math.PI * s.radius ** 2 * s.halfLength;
    case 'torus': return 2 * Math.PI ** 2 * s.radius * s.tube ** 2;
    case 'hull': return hullMass(hullOf(s.points)).volume;
    case 'plane': return 0;
  }
};

/** One entry per body. A body with several visuals is made of what its largest one looks like. */
export function mattersOf(scene: SceneDesc): BodyMatter[] {
  const out = scene.bodies.map((): BodyMatter => ({ matter: 'none', material: -1 }));
  const largest = new Float64Array(scene.bodies.length).fill(-1), total = new Float64Array(scene.bodies.length);
  const main = new Int32Array(scene.bodies.length).fill(-1);
  scene.visuals.forEach((v, i) => {
    const volume = volumeOf(v.shape);
    total[v.body]! += volume;
    if (volume > largest[v.body]!) { largest[v.body] = volume; main[v.body] = i; }
  });
  main.forEach((at, body) => {
    if (at < 0) return;
    const { material, shape } = scene.visuals[at]!, look = scene.materials[material], desc = scene.bodies[body]!;
    if (!look) return;
    const matter = shape.type === 'plane' ? 'floor' : matterOf(look, desc.motion === 'dynamic' && total[body]! > 0 ? desc.mass / total[body]! : null);
    out[body] = { matter, material };
  });
  if (scene.surfaces.length > 0) {
    const inside = new Set(scene.tets.flatMap((t) => t.bodies));
    for (const s of scene.surfaces) for (const body of s.triangles) out[body] = { matter: inside.has(body) ? 'jelly' : 'cloth', material: s.material };
  }
  return out;
}
