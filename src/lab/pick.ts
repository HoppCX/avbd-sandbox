// Ray casting against the bodies of a figure, on the poses the page already has.
import { hullOf } from '../math/hull.ts';
import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';
import type { Quat, SceneDesc, Shape, Vec3 } from '../scene/types.ts';
import type { PickHit } from '../sim/types.ts';
import { POSE_STRIDE } from './protocol.ts';

interface LocalHit {
  t: number;
  /** Unit normal in the shape's frame. */
  n: Vec3;
}

/** Seven variants side by side leave a chain link two pixels wide, so a near miss of this angle still counts. */
const FORGIVING = 0.012;

const poseAt = (poses: Float32Array, body: number): { p: Vec3; q: Quat } => {
  const at = body * POSE_STRIDE;
  return { p: [poses[at]!, poses[at + 1]!, poses[at + 2]!], q: [poses[at + 4]!, poses[at + 5]!, poses[at + 6]!, poses[at + 7]!] };
};

/** World position of a body-local point. */
export function worldPoint(poses: Float32Array, body: number, local: Vec3): Vec3 {
  const { p, q } = poseAt(poses, body);
  return v3.add(p, quat.rotate(q, local));
}

/** Entry into a sphere about `c`; a ray that starts inside does not hit. */
function raySphere(o: Vec3, d: Vec3, c: Vec3, r: number): LocalHit | null {
  const m = v3.sub(o, c), mid = -v3.dot(m, d);
  const foot = v3.addScaled(m, d, mid), q = r * r - v3.lengthSq(foot);
  if (q < 0) return null;
  const s = Math.sqrt(q);
  return mid - s < 0 ? null : { t: mid - s, n: v3.scale(v3.addScaled(foot, d, -s), 1 / r) };
}

function rayBox(o: Vec3, d: Vec3, half: Vec3): LocalHit | null {
  let enter = -Infinity, leave = Infinity, axis = 0;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]!) < 1e-12) {
      if (Math.abs(o[k]!) > half[k]!) return null;
      continue;
    }
    const a = (-half[k]! - o[k]!) / d[k]!, b = (half[k]! - o[k]!) / d[k]!;
    if (Math.min(a, b) > enter) { enter = Math.min(a, b); axis = k; }
    leave = Math.min(leave, Math.max(a, b));
  }
  if (enter < 0 || enter > leave) return null;
  const n: Vec3 = [0, 0, 0];
  n[axis] = -Math.sign(d[axis]!);
  return { t: enter, n };
}

/** Capsule along Y: the first entry into its cylinder or one of its two end spheres. */
function rayCapsule(o: Vec3, d: Vec3, r: number, halfLength: number): LocalHit | null {
  const inside = Math.hypot(o[0], o[1] - Math.min(halfLength, Math.max(-halfLength, o[1])), o[2]) < r;
  if (inside) return null;
  let best: LocalHit | null = null;
  for (const y of [halfLength, -halfLength]) {
    const hit = raySphere(o, d, [0, y, 0], r);
    if (hit && (!best || hit.t < best.t)) best = hit;
  }
  const a = d[0] * d[0] + d[2] * d[2], b = o[0] * d[0] + o[2] * d[2], c = o[0] * o[0] + o[2] * o[2] - r * r;
  const q = b * b - a * c;
  if (a > 1e-12 && q >= 0) {
    const t = (-b - Math.sqrt(q)) / a;
    const y = o[1] + t * d[1];
    if (t >= 0 && Math.abs(y) <= halfLength && (!best || t < best.t)) best = { t, n: [(o[0] + t * d[0]) / r, 0, (o[2] + t * d[2]) / r] };
  }
  return best;
}

/** What is left of the ray between planes, each a normal and how far it is from the origin. */
function rayPlanes(o: Vec3, d: Vec3, planes: readonly { normal: Vec3; offset: number }[], grow: number): LocalHit | null {
  let enter = -Infinity, leave = Infinity, n: Vec3 = [0, 0, 0];
  for (const { normal, offset } of planes) {
    const gap = offset + grow - v3.dot(normal, o), speed = v3.dot(normal, d);
    if (Math.abs(speed) < 1e-12) {
      if (gap < 0) return null;
    } else if (speed > 0) leave = Math.min(leave, gap / speed);
    else if (gap / speed > enter) { enter = gap / speed; n = normal; }
  }
  return enter < 0 || enter > leave ? null : { t: enter, n };
}

/** Solid cylinder along Y. */
function rayCylinder(o: Vec3, d: Vec3, r: number, halfLength: number): LocalHit | null {
  const ends = rayPlanes(o, d, [{ normal: [0, 1, 0], offset: halfLength }, { normal: [0, -1, 0], offset: halfLength }], 0);
  const a = d[0] * d[0] + d[2] * d[2], b = o[0] * d[0] + o[2] * d[2], c = o[0] * o[0] + o[2] * o[2] - r * r, q = b * b - a * c;
  const inside = (t: number): boolean => Math.hypot(o[0] + t * d[0], o[2] + t * d[2]) <= r;
  if (ends && inside(ends.t)) return ends;
  if (a < 1e-12 || q < 0) return null;
  const t = (-b - Math.sqrt(q)) / a;
  return t >= 0 && Math.abs(o[1] + t * d[1]) <= halfLength ? { t, n: [(o[0] + t * d[0]) / r, 0, (o[2] + t * d[2]) / r] } : null;
}

/** `grow` widens the shape on all sides. */
function rayShape(o: Vec3, d: Vec3, s: Shape, grow: number): LocalHit | null {
  switch (s.type) {
    case 'box': return rayBox(o, d, [s.half[0] + grow, s.half[1] + grow, s.half[2] + grow]);
    case 'sphere': return raySphere(o, d, [0, 0, 0], s.radius + grow);
    case 'capsule': return rayCapsule(o, d, s.radius + grow, s.halfLength);
    case 'cylinder': return rayCylinder(o, d, s.radius + grow, s.halfLength + grow);
    case 'hull': return rayPlanes(o, d, hullOf(s.points).faces, grow);
    case 'plane': return d[1] < -1e-9 && o[1] >= 0 ? { t: -o[1] / d[1], n: [0, 1, 0] } : null;
  }
}

function cast(scene: SceneDesc, poses: Float32Array, origin: Vec3, d: Vec3, tolerance: number): PickHit | null {
  let best: PickHit | null = null;
  scene.colliders.forEach((c, collider) => {
    const dynamic = scene.bodies[c.body]!.motion === 'dynamic';
    if (tolerance > 0 && !dynamic) return;
    const { p, q } = poseAt(poses, c.body);
    const centre = v3.add(p, quat.rotate(q, c.pos)), rot = quat.mul(q, c.rot);
    const grow = tolerance * v3.distance(centre, origin);
    const hit = rayShape(quat.rotateInv(rot, v3.sub(origin, centre)), quat.rotateInv(rot, d), c.shape, grow);
    if (!hit || (best && hit.t >= best.distance)) return;
    const normal = quat.rotate(rot, hit.n), point = v3.addScaled(v3.addScaled(origin, d, hit.t), normal, -grow);
    best = { body: c.body, collider, point, normal, distance: hit.t, local: quat.rotateInv(q, v3.sub(point, p)), dynamic };
  });
  return best;
}

/** Nearest particle within the tolerance of the ray: cloth has no colliders worth hitting. */
function castParticles(scene: SceneDesc, poses: Float32Array, origin: Vec3, d: Vec3): PickHit | null {
  let best: PickHit | null = null, angle = FORGIVING;
  scene.bodies.forEach((b, body) => {
    if (b.motion !== 'dynamic' || b.inertia.some((x) => x !== 0)) return;
    const { p } = poseAt(poses, body);
    const along = v3.dot(v3.sub(p, origin), d);
    if (along <= 0) return;
    const off = v3.distance(p, v3.addScaled(origin, d, along)) / along;
    if (off >= angle) return;
    angle = off;
    best = { body, collider: -1, point: p, normal: v3.neg(d), distance: along, local: [0, 0, 0], dynamic: true };
  });
  return best;
}

/** What the ray meets first; if that cannot move, the nearest thing that can and is only just missed. */
export function pickBody(scene: SceneDesc, poses: Float32Array, origin: Vec3, direction: Vec3): PickHit | null {
  const d = v3.normalize(direction);
  const exact = cast(scene, poses, origin, d, 0);
  if (exact?.dynamic) return exact;
  const near = cast(scene, poses, origin, d, FORGIVING) ?? castParticles(scene, poses, origin, d);
  // Not through a wall.
  return near && (!exact || near.distance <= exact.distance) ? near : exact;
}
