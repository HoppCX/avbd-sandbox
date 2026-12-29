// A crawler loader (loader-machine.ts) in a yard: a bay with a heap of loose stones, a balance that shows how much of it has been moved, and light things
// in the way.

import { SceneBuilder, type Part } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { createRng } from '../../math/rng.ts';
import { floor, paint, paints } from './common.ts';
import { HEAP } from './loader-heap.ts';
import { loader as machine } from './loader-machine.ts';

/** Middle of the heap, and the inner size of its bay: half the width, and the depth from the middle to the wall at the back. */
export const BAY: Vec3 = [0, 0, -6.6];
const BAY_WIDTH = 2;
const BAY_DEPTH = 1.35;

/** The balance stands to the right of the way to the heap, and is filled from the left. */
const SCALE: Vec3 = [6.9, 0, -2.6];
/** From the pins on the post to those of the tray, and the way either of the balance, radians. */
const ARM = 1.3;
const SWING = 0.28;
/** N/m of the spring that weighs, on a lever of half the arm: some 1500 kg press the tray all the way down. */
const WEIGHING = 70_000;

/** Shapes of the stones, m, always the same ones in the same order: loader-heap.ts knows only where they lie. */
export function stones(): { parts: Part[]; colour: number }[] {
  const rng = createRng(955);
  const oblique = quat.fromAxisAngle([0.36, 0.48, 0.8], 0.85);
  return Array.from({ length: 290 }, (_, i) => {
    // Many small ones and a few big ones.
    const size = 0.052 + 0.085 * rng.next() ** 1.6, colour = rng.int(4);
    const half: Vec3 = [size, size * rng.range(0.6, 0.95), size * rng.range(0.7, 1.15)];
    if (i % 2 === 0) return { colour, parts: [{ shape: { type: 'box', half } }] };
    // Two blocks through each other make a rounder stone, which still does not roll away.
    const core = v3.scale(half, 0.82);
    return { colour, parts: [{ shape: { type: 'box', half: core } }, { shape: { type: 'box', half: core }, rot: oblique, density: 0 }] };
  });
}

export const loader: SceneDef = {
  id: 'loader',
  title: 'Track loader',
  category: 'machines',
  caption: 'Two tracks of 32 hinged shoes run round sprocket, rollers and a sprung idler, and carry six tonnes. The bucket moves on hydraulic cylinders. What you tip into the tray of the balance presses it down.',
  hint: 'Lower the bucket and drive into the heap, roll the bucket back, lift, and tip the stones into the tray on the right.',
  keys: ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'],
  controls: {
    left: { x: { label: 'Steer', ends: ['left', 'right'] }, y: { label: 'Drive', ends: ['back', 'ahead'] } },
    right: { x: { label: 'Bucket', ends: ['roll back', 'tip'] }, y: { label: 'Arms', ends: ['lower', 'lift'] } },
  },
  build() {
    const b = new SceneBuilder();
    // Hard ground with some dust on it: a track has to slide sideways when it turns.
    floor(b, [0.79, 0.72, 0.6], 0.45);
    const { chassis } = machine(b);

    const concrete = paint(b, [0.72, 0.7, 0.65], { roughness: 0.95, pattern: 3 });
    const thick = 0.14, high = 0.55;
    for (const side of [-1, 1]) {
      b.box([thick, high * 0.8, BAY_DEPTH + 0.2], { at: [BAY[0] + side * (BAY_WIDTH + thick), high * 0.8, BAY[2] - 0.2], motion: 'static', material: concrete });
    }
    b.box([BAY_WIDTH + 2 * thick, high, thick], { at: [BAY[0], high, BAY[2] - BAY_DEPTH - 0.2 - thick], motion: 'static', material: concrete });

    const rock = [...paints(b, ['slate', 'bone', 'umber'], { roughness: 0.95, pattern: 3 }), paint(b, [0.58, 0.49, 0.39], { roughness: 0.95, pattern: 3 })];
    for (const [i, { parts, colour }] of stones().entries()) {
      const pose = HEAP[i];
      if (!pose) break;
      const [x, y, z, ...turn] = pose.map((n) => n / 10_000) as [number, number, number, number, number, number, number];
      b.compound(parts, { at: [BAY[0] + x, y, BAY[2] + z], rot: quat.normalize(turn), density: 2300, friction: 0.7, material: rock[colour]! });
    }

    balance(b, concrete);
    clutter(b);

    b.follow(chassis, true);
    b.params({ substeps: 2 });
    b.camera({ target: [0.2, 0.9, -1.6], distance: 9.2, yaw: -0.5, pitch: 0.44 });
    return b.build();
  },
};

/** A tray on two parallel arms, which keep it level, against a weight and a spring: the arrow climbs as the stones arrive. */
function balance(b: SceneBuilder, concrete: number): void {
  const frame = paint(b, 'prussian', { roughness: 0.5 });
  const tray = paint(b, 'verdigris', { roughness: 0.6 });
  const board = paint(b, 'bone', { roughness: 0.7 });
  const mark = paint(b, 'vermilion', { roughness: 0.5 });
  const steel = paint(b, 'charcoal', { roughness: 0.5, metalness: 0.4 });
  const [px, , pz] = SCALE;
  const LOW = 0.64, HIGH = 1.04, LEFT = px - ARM;
  const world = (x: number, y: number, z = 0): Vec3 => [x, y, pz + z];
  const family = b.newFamily(), across: Vec3 = [0, 0, 1];
  const lift = ARM * Math.sin(SWING), reach = ARM * Math.cos(SWING);
  const tilted = quat.fromAxisAngle(across, -SWING);

  const post = b.compound([
    ...[-1, 1].map((s): Part => ({ shape: { type: 'box', half: [0.08, 0.62, 0.05] }, pos: world(px, 0.62, s * 0.36), material: frame })),
    { shape: { type: 'box', half: [0.55, 0.06, 0.55] }, pos: world(px, 0.06), material: concrete },
  ], { at: [0, 0, 0], motion: 'static', family });
  // The kerb keeps the tracks off the tray.
  b.box([0.1, 0.2, 1.35], { at: world(LEFT - 1.82, 0.2), motion: 'static', material: concrete });

  // Built as it hangs when it is empty: up.
  const pan = b.compound([
    { shape: { type: 'box', half: [0.76, 0.025, 1.3] }, pos: [-0.8, -0.1, 0] },
    ...[-1, 1].map((s): Part => ({ shape: { type: 'box', half: [0.76, 0.24, 0.025] }, pos: [-0.8, 0.13, s * 1.275] })),
    { shape: { type: 'box', half: [0.025, 0.2, 1.25] }, pos: [-1.535, 0.09, 0] },
    { shape: { type: 'box', half: [0.025, 0.32, 1.25] }, pos: [-0.065, 0.21, 0] },
    { shape: { type: 'box', half: [0.03, 0.27, 0.3] }, pos: [-0.01, 0.2, 0], material: frame },
  ], { at: world(px - reach, LOW + lift), mass: 200, material: tray, friction: 0.6, family });
  const beam = b.compound([
    ...[-1, 1].map((s): Part => ({ shape: { type: 'box', half: [1.15, 0.05, 0.03] }, pos: [-0.15, 0, s * 0.27], material: frame })),
    { shape: { type: 'box', half: [0.2, 0.2, 0.42] }, pos: [1.0, 0, 0], density: 7000, material: steel },
  ], { at: world(px, LOW), rot: tilted, mass: 420, family });
  const link = b.box([ARM / 2, 0.03, 0.05], { at: world(px - reach / 2, HIGH + lift / 2), rot: tilted, mass: 25, material: frame, family });
  // Built at the upper end of its way, so that zero is up; stones turn it the other way.
  b.hinge(post, beam, world(px, LOW), across, { limit: [0, 2 * SWING] });
  b.hinge(post, link, world(px, HIGH), across);
  b.hinge(beam, pan, world(px - reach, LOW + lift), across);
  b.hinge(link, pan, world(px - reach, HIGH + lift), across);

  const seat = world(px - 0.62, 0.1), eye = b.worldPoint(beam, [-ARM / 2, 0, 0]);
  b.spring(post, seat, beam, eye, { stiffness: WEIGHING, damping: 5000, rest: Math.hypot(eye[0] - seat[0], eye[1] - seat[1]) + 0.004, radius: 0.04, material: mark });

  // The arrow, and the board that it climbs along.
  const edge = px + 1.62;
  b.visual(beam, { type: 'box', half: [0.2, 0.025, 0.05] }, { pos: [1.4, 0, 0], material: mark });
  const sign = b.box([0.04, 0.72, 0.12], { at: world(edge + 0.1, 0.72), motion: 'static', material: board });
  for (let i = 0; i <= 3; i++) {
    const angle = SWING * ((2 * i) / 3 - 1);
    b.visual(sign, { type: 'box', half: [0.042, 0.012, i % 3 === 0 ? 0.122 : 0.07] }, { pos: [0, LOW + 1.62 * Math.sin(angle) - 0.72, 0], material: i === 3 ? mark : steel });
  }
}

/** Drums and crates that weigh next to nothing for a machine of this size. */
function clutter(b: SceneBuilder): void {
  const drums = paints(b, ['verdigris', 'prussian', 'vermilion'], { roughness: 0.5, metalness: 0.2 });
  const crate = paint(b, [0.72, 0.56, 0.37], { roughness: 0.8, pattern: 1 });
  for (const [i, [x, z]] of ([[-3.4, -3.2], [-4, -2.7], [-3.9, -3.7], [-4.6, -3.2], [-3.3, -4.2]] as const).entries()) {
    const drum = b.box([0.2, 0.42, 0.2], { at: [x, 0.42, z], mass: 24, friction: 0.5, visible: false });
    b.visual(drum, { type: 'cylinder', radius: 0.235, halfLength: 0.42 }, { material: drums[i % 3]! });
    for (const y of [-0.41, -0.14, 0.14, 0.41]) b.visual(drum, { type: 'torus', radius: 0.232, tube: 0.012 }, { pos: [0, y, 0], material: drums[i % 3]! });
  }
  for (const [x, y, z] of [[-4.2, 0.25, 0.4], [-4.2, 0.25, -0.2], [-4.2, 0.751, 0.1], [-3.4, 0.25, 0.9]] as const) {
    b.box([0.25, 0.25, 0.25], { at: [x, y, z], mass: 20, friction: 0.5, material: crate });
  }
}
