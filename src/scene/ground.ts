import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';
import type { SceneDesc } from './types.ts';

/** Height of the first level plane, which the renderer draws as the ground. */
export function groundHeight(scene: SceneDesc): number | null {
  for (const c of scene.colliders) {
    if (c.shape.type !== 'plane') continue;
    const body = scene.bodies[c.body]!;
    const up = quat.rotate(quat.mul(body.rot, c.rot), [0, 1, 0]);
    if (up[1] > 0.9999) return v3.add(body.pos, quat.rotate(body.rot, c.pos))[1];
  }
  return null;
}
