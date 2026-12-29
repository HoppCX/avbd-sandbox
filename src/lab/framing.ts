// Where the variants stand, where the camera has to be to show all of them beside the panels, and where the sub-captions go.
import { cameraFrame, transformPoint } from '../render/math.ts';
import type { CameraState } from '../render/types.ts';
import type { CameraDesc, SceneDesc, Vec3, VisualShape } from '../scene/types.ts';
import { hullReach } from '../math/hull.ts';
import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';

export interface Box {
  min: Vec3;
  max: Vec3;
}

/** CSS pixels kept free on each side of the window. */
export interface Insets {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Viewport {
  /** CSS pixels. */
  width: number;
  height: number;
}

export const NO_INSETS: Readonly<Insets> = { left: 0, top: 0, right: 0, bottom: 0 };

/** Offsets for `count` variants in a row along x, centred on the origin, `spacing` metres apart. */
export const row = (count: number, spacing: number): Vec3[] => Array.from({ length: count }, (_, i) => [(i - (count - 1) / 2) * spacing, 0, 0]);

// ------------------------------------------------------------------------------------------------------------------- extents

/** Half extents of a shape in its own frame. */
function halfExtents(s: VisualShape): Vec3 | null {
  switch (s.type) {
    case 'box': return s.half;
    case 'sphere': return [s.radius, s.radius, s.radius];
    case 'capsule': return [s.radius, s.radius + s.halfLength, s.radius];
    case 'cylinder': return [s.radius, s.halfLength, s.radius];
    case 'hull': return hullReach(s.points);
    case 'torus': return [s.radius + s.tube, s.tube, s.radius + s.tube];
    case 'plane': return null;
  }
}

/** Box around everything in a scene but its ground planes, where it starts. */
export function sceneBounds(scene: SceneDesc): Box {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const include = (p: Vec3, half: Vec3): void => {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, p[k]! - half[k]!);
      max[k] = Math.max(max[k]!, p[k]! + half[k]!);
    }
  };
  for (const part of [...scene.visuals, ...scene.colliders]) {
    const half = halfExtents(part.shape), body = scene.bodies[part.body]!;
    if (!half) continue;
    const q = quat.mul(body.rot, part.rot);
    const axes = [quat.rotate(q, [half[0], 0, 0]), quat.rotate(q, [0, half[1], 0]), quat.rotate(q, [0, 0, half[2]])];
    const reach = [0, 1, 2].map((k) => axes.reduce((sum, a) => sum + Math.abs(a[k]!), 0)) as Vec3;
    include(v3.add(body.pos, quat.rotate(body.rot, part.pos)), reach);
  }
  // Cloth and other bodies without a shape of their own.
  for (const s of scene.surfaces) for (const i of s.triangles) include(scene.bodies[i]!.pos, [0, 0, 0]);
  return min[0] <= max[0] ? { min, max } : { min: [-1, 0, -1], max: [1, 2, 1] };
}

export const shift = (b: Box, by: Vec3): Box => ({ min: v3.add(b.min, by), max: v3.add(b.max, by) });

const corners = (b: Box): Vec3[] =>
  Array.from({ length: 8 }, (_, i) => [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]);

// -------------------------------------------------------------------------------------------------------------------- camera

export const DEFAULT_FOV = 0.8;

export function eyeOf(camera: CameraDesc): Vec3 {
  const { target, distance, yaw, pitch } = camera;
  return v3.add(target, [distance * Math.sin(yaw) * Math.cos(pitch), distance * Math.sin(pitch), distance * Math.cos(yaw) * Math.cos(pitch)]);
}

export const cameraState = (camera: CameraDesc): CameraState => ({
  eye: eyeOf(camera), target: camera.target, up: [0, 1, 0], fov: camera.fov ?? DEFAULT_FOV,
});

/**
 * The closest camera with the given direction that keeps all boxes inside the free part of the window, which must not be empty. The orbit target ends up
 * in the middle of the window, which is not the middle of the free part, at the depth of the boxes' centre.
 */
export function fitCamera(boxes: readonly Box[], view: Pick<CameraDesc, 'yaw' | 'pitch' | 'fov'>, port: Viewport, insets: Insets): CameraDesc {
  const fov = view.fov ?? DEFAULT_FOV;
  const unit = cameraFrame(cameraState({ target: [0, 0, 0], distance: 1, yaw: view.yaw, pitch: view.pitch, fov }), port.width / port.height);
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k]!, b.min[k]!); max[k] = Math.max(max[k]!, b.max[k]!); }
  const centre = v3.scale(v3.add(min, max), 0.5);
  // Corners in camera axes: right, up, and away from the eye.
  const points = boxes.flatMap(corners).map((p): Vec3 => {
    const d = v3.sub(p, centre);
    return [v3.dot(d, unit.right), v3.dot(d, unit.up), v3.dot(d, unit.forward)];
  });

  // Edges of the free part as tangents of view angles.
  const edge = (from: number, to: number, size: number, tan: number): [number, number] => [((2 * from) / size - 1) * tan, (1 - (2 * to) / size) * tan];
  const spans = [edge(insets.left, insets.right, port.width, unit.tanX), edge(insets.bottom, insets.top, port.height, unit.tanY)] as const;

  // Seen from distance D with the axis through c, point p is inside when lo (z + D) <= p - c <= hi (z + D). There is a c for all
  // points once max(p - hi (z + D)) <= min(p - lo (z + D)), whose two sides close in on each other at the rate hi - lo.
  const room = (axis: 0 | 1, distance: number): { from: number; to: number } => {
    const [lo, hi] = spans[axis];
    let from = -Infinity, to = Infinity;
    for (const p of points) {
      from = Math.max(from, p[axis] - hi * (p[2] + distance));
      to = Math.min(to, p[axis] - lo * (p[2] + distance));
    }
    return { from, to };
  };
  let distance = 0;
  for (const p of points) distance = Math.max(distance, 0.05 - p[2]);
  for (const axis of [0, 1] as const) {
    const at0 = room(axis, 0);
    distance = Math.max(distance, (at0.from - at0.to) / (spans[axis][1] - spans[axis][0]));
  }
  const middle = ([0, 1] as const).map((axis) => { const r = room(axis, distance); return (r.from + r.to) / 2; }) as [number, number];
  const target = v3.add(centre, v3.add(v3.scale(unit.right, middle[0]), v3.scale(unit.up, middle[1])));
  return { target, distance, yaw: view.yaw, pitch: view.pitch, fov };
}

/**
 * All ways to keep clear of a set of panels by giving up a strip along one side for each. Which one is best depends on the shape
 * of what has to fit, so fitFigure tries them.
 */
export function freeAreas(panels: readonly Rect[], port: Viewport): Insets[] {
  let areas: Insets[] = [{ ...NO_INSETS }];
  for (const p of panels) {
    if (p.right <= 0 || p.bottom <= 0 || p.left >= port.width || p.top >= port.height || p.right <= p.left || p.bottom <= p.top) continue;
    areas = areas.flatMap((a) => {
      const hidden = p.left < port.width - a.right && p.right > a.left && p.top < port.height - a.bottom && p.bottom > a.top;
      if (!hidden) return [a];
      return [{ ...a, left: p.right }, { ...a, right: port.width - p.left }, { ...a, top: p.bottom }, { ...a, bottom: port.height - p.top }];
    });
  }
  const unique = new Map(areas.map((a) => [`${a.left},${a.top},${a.right},${a.bottom}`, a]));
  return [...unique.values()].filter((a) => a.left + a.right < port.width && a.top + a.bottom < port.height);
}

/** Height of the eye above the ground, as a share of its distance, below which the floor closes up into a line or the eye sinks into it. */
const EYE_CLEARANCE = 0.03;

/** Tilts the view down for as long as the eye would be in the ground, which happens when the free area is high up in the window. */
function fitAbove(ground: number | null, boxes: readonly Box[], view: Pick<CameraDesc, 'yaw' | 'pitch' | 'fov'>, port: Viewport, insets: Insets): CameraDesc {
  for (let pitch = view.pitch; ; pitch += 0.02) {
    const camera = fitCamera(boxes, { ...view, pitch }, port, insets);
    if (ground === null || pitch > 1.3 || eyeOf(camera)[1] >= ground + EYE_CLEARANCE * camera.distance) return camera;
  }
}

/** A fit this much farther away than the closest one still counts as equally good. */
const SAME_SIZE = 1.08;
/** An area has to leave this share of the window's width and height to be of use. */
const USEFUL = 0.2;

/**
 * Fits the boxes into the free area that shows them largest; `extra` is kept free inside each area. Among areas that do about
 * equally well the roomiest wins, so that a wide row of variants sits in the middle of the page and not in a strip along the top.
 */
export function fitFigure(boxes: readonly Box[], view: Pick<CameraDesc, 'yaw' | 'pitch' | 'fov'>, port: Viewport, panels: readonly Rect[], extra: Insets, ground: number | null): CameraDesc {
  const areas = freeAreas(panels, port).map((a): Insets => ({ left: a.left + extra.left, top: a.top + extra.top, right: a.right + extra.right, bottom: a.bottom + extra.bottom }));
  const useful = areas.filter((a) => port.width - a.left - a.right >= USEFUL * port.width && port.height - a.top - a.bottom >= USEFUL * port.height);
  // On a small window full of panels nothing is left. Then the figure is shown as if they were not there.
  const fits = (useful.length > 0 ? useful : [extra]).map((a) => ({
    room: (port.width - a.left - a.right) * (port.height - a.top - a.bottom), camera: fitAbove(ground, boxes, view, port, a),
  }));
  const closest = Math.min(...fits.map((f) => f.camera.distance));
  return fits.filter((f) => f.camera.distance <= closest * SAME_SIZE).reduce((a, b) => (b.room > a.room ? b : a)).camera;
}

// -------------------------------------------------------------------------------------------------------------------- labels

export interface LabelSpot {
  /** CSS pixels. */
  x: number;
  y: number;
  visible: boolean;
}

/** What each box covers of the window, or null if it reaches behind the eye. */
export function onScreen(boxes: readonly Box[], camera: CameraState, port: Viewport): (Rect | null)[] {
  const frame = cameraFrame(camera, port.width / port.height);
  return boxes.map((box) => {
    const r: Rect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const p of corners(box)) {
      const c = transformPoint(frame.viewProj, p);
      if (c[3] <= frame.near) return null;
      const x = (c[0] / c[3] * 0.5 + 0.5) * port.width, y = (0.5 - c[1] / c[3] * 0.5) * port.height;
      r.left = Math.min(r.left, x); r.right = Math.max(r.right, x); r.top = Math.min(r.top, y); r.bottom = Math.max(r.bottom, y);
    }
    return r;
  });
}

export const union = (rects: readonly Rect[]): Rect => rects.reduce(
  (a, b) => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) }),
  { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
);

/**
 * The middle of each box's lower edge on screen. Spots move down by up to `reach` pixels to line up with the lowest one, so that the
 * sub-captions of a row seen from an angle still read as a line of text.
 */
export function underBoxes(boxes: readonly Box[], camera: CameraState, port: Viewport, reach = 0): LabelSpot[] {
  const spots = onScreen(boxes, camera, port).map((r): LabelSpot => {
    if (!r) return { x: 0, y: 0, visible: false };
    const x = (r.left + r.right) / 2;
    return { x, y: r.bottom, visible: x > 0 && x < port.width && r.bottom > 0 && r.bottom < port.height };
  });
  const baseline = spots.reduce((y, s) => (s.visible ? Math.max(y, s.y) : y), -Infinity);
  return spots.map((s) => (s.visible ? { ...s, y: Math.min(baseline, s.y + reach) } : s));
}
