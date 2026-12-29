// The opening view on an upright window. Scenes are composed for a wide one, and the whole of that picture on a phone would be a stamp between empty
// margins. So it is trimmed to what stands in it.
import type { CameraDesc, SceneDesc, Vec3, VisualShape } from '../scene/types.ts';
import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';
import { DEFAULT_FOV, DESIGN_ASPECT } from './camera.ts';

/** Room at the sides, as a share of the scene's width: things fall over. */
const MARGIN = 0.12;
/** The narrowest picture, as width by height. Closer than this the camera would stand in the middle of things that are tall or deep. */
const LEAST = 0.8;
/** Metres per second. What comes flying in from outside should not make small what it flies at. */
const FLYING = 2;
/** Furthest move to the side, as a share of the distance. What stands far to one side at the start is about to swing or roll to the other. */
const ASIDE = 0.1;

/** How far a shape reaches along `axis`, given in the frame of the shape. */
const reach = (s: VisualShape, axis: Vec3): number => {
  switch (s.type) {
    case 'box': return Math.abs(axis[0]) * s.half[0] + Math.abs(axis[1]) * s.half[1] + Math.abs(axis[2]) * s.half[2];
    case 'sphere': return s.radius;
    case 'capsule': case 'cylinder': return s.radius + Math.abs(axis[1]) * s.halfLength;
    case 'hull': return s.points.reduce((most, p) => Math.max(most, v3.dot(p, axis)), 0);
    case 'torus': return s.radius + s.tube;
    case 'plane': return Infinity;
  }
};

/**
 * `aspect` is the ratio of width to height that `view`, centred on the scene, needs to show it. Scenes that reach
 * beyond the picture they were composed for do so here too. */
export function trim(scene: Pick<SceneDesc, 'bodies' | 'visuals' | 'surfaces' | 'camera'>): { view: CameraDesc; aspect: number } {
  const { camera: view } = scene, { target, distance, yaw, pitch } = view;
  const right: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)], back: Vec3 = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  let l = Infinity, r = -Infinity;
  const add = (at: Vec3, radius: number): void => {
    const p = v3.sub(at, target), depth = distance - v3.dot(p, back);
    // The ground and other backdrops go on beyond every edge anyway.
    if (radius > distance / 2 || depth < distance / 8) return;
    l = Math.min(l, (v3.dot(p, right) - radius) / depth);
    r = Math.max(r, (v3.dot(p, right) + radius) / depth);
  };
  for (const v of scene.visuals) {
    const { pos, rot, linVel } = scene.bodies[v.body]!;
    if (v3.length(linVel) > FLYING) continue;
    const turned = quat.mul(rot, v.rot);
    add(v3.add(pos, quat.rotate(rot, v.pos)), reach(v.shape, quat.rotateInv(turned, right)));
  }
  for (const s of scene.surfaces) for (const i of s.triangles) add(scene.bodies[i]!.pos, 0);
  if (l > r) return { view, aspect: DESIGN_ASPECT };
  const middle = Math.min(ASIDE, Math.max(-ASIDE, (l + r) / 2));
  const aspect = (Math.max(r - middle, middle - l) * (1 + MARGIN)) / Math.tan((view.fov ?? DEFAULT_FOV) / 2);
  return { view: { ...view, target: v3.addScaled(target, right, middle * distance) }, aspect: Math.min(DESIGN_ASPECT, Math.max(LEAST, aspect)) };
}
