// A small expedition vehicle: double wishbones with coil springs, front wheels steered by their tie rods, a motor in every hub.
// All of it is real: the arms are hinged, the uprights sit between them on ball joints, and only the tyres touch the ground.

import { SceneBuilder, type Part } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';
import { floor, paint } from './common.ts';
import { course } from './rover-course.ts';

/** Radius of a tyre and half its width. */
const WHEEL = 0.38;
const WIDTH = 0.125;
/** Half the distance between the axles and between the wheels of one axle. The rover faces -Z, so +X is its right-hand side. */
const AXLE = 1.15;
const TRACK = 0.84;
/** Where the arms are hinged to the frame and where they hold the upright: distance from the middle, and height. */
const LOWER = { inner: 0.32, y: 0.25 };
const UPPER = { inner: 0.36, y: 0.53 };
const PIN = 0.7;
/** Travel of a wheel up and down from where it rests. */
const TRAVEL = 0.13;
/** The tie rods run behind the axle: from the frame to an arm on the upright. */
const TIE = { inner: 0.34, y: 0.4, back: 0.17 };
/** Lower end of a coil on the lower arm, upper end on the frame. */
const COIL = { foot: 0.58, head: [0.42, 0.93] as const };

const MASS = { frame: 380, arm: 5, upright: 8, wheel: 18 };
/** Swings of the frame on its springs per second, and damping as a share of critical. */
const PITCH = 1.3;
const DAMPING = 0.3;

/** m/s, and m/s^2 for speeding up, braking and rolling to a stop. */
const TOP = 8.5;
const REVERSE = 3.5;
const GAIN = 5.5;
const BRAKE = 8;
const COAST = 4.5;
/** m/s^2 with the handbrake on: the front wheels roll on and pull the tail round. */
const DRAG = 3.5;
/** Tightest bend, m, and the sideways acceleration that the steering does not ask to exceed. */
const TURN = 4.2;
const GRIP = 7.5;
/** 1/m per second: how fast the bend tightens and opens. */
const STEER = 0.55;
const CENTRE = 0.9;
/** N m of the hub motors. Those at the rear can lock their wheels. */
const TORQUE = { front: 320, rear: 950 };

interface Wheel { joint: number; side: number; end: number; speed: number }
interface Tie { rod: number; side: number; length: number }

/** How long the tie rod of a front wheel is when the wheel is turned to the right by `angle`. */
const tieLength = (side: number, angle: number): number =>
  Math.hypot(side * PIN - TIE.back * Math.sin(angle) - side * TIE.inner, TIE.back * Math.cos(angle) - TIE.back);

/** Stiffness, damping and free length of a coil that carries its share of the frame with the arms level. */
function coilFor(length: number, ratio: number): { stiffness: number; damping: number; rest: number } {
  const share = MASS.frame / 4, rate = share * (2 * Math.PI * PITCH) ** 2;
  const stiffness = rate / ratio ** 2;
  return { stiffness, damping: (2 * DAMPING * Math.sqrt(rate * share)) / ratio ** 2, rest: length + (share * 9.81) / ratio / stiffness };
}

/** Builds the rover standing at the origin, and the script that drives it. Returns its frame. */
function vehicle(b: SceneBuilder): number {
  const body = paint(b, 'vermilion', { roughness: 0.38, metalness: 0.1 });
  const dark = paint(b, 'charcoal', { roughness: 0.6, metalness: 0.3 });
  const tyre = paint(b, 'charcoal', { roughness: 0.95 });
  const light = paint(b, 'bone', { roughness: 0.45 });
  const accent = paint(b, 'ochre', { roughness: 0.4, metalness: 0.35 });
  const leather = paint(b, 'umber', { roughness: 0.8 });
  const canvas = paint(b, 'sage', { roughness: 0.95 });
  const glow = paint(b, [1, 0.93, 0.76], { emissive: 2.2 });
  const stop = paint(b, [0.85, 0.12, 0.08], { emissive: 0.9 });
  const family = b.newFamily();

  const box = (half: Vec3, pos: Vec3, material: number, density = 300): Part => ({ shape: { type: 'box', half }, pos, material, density });
  const between = (p: Vec3, q: Vec3) => ({ pos: v3.lerp(p, q, 0.5), rot: quat.fromTo([0, 1, 0], v3.normalize(v3.sub(q, p))), half: v3.distance(p, q) / 2 });
  const tube = (p: Vec3, q: Vec3, radius: number, material: number): Part => {
    const { pos, rot, half } = between(p, q);
    return { shape: { type: 'capsule', radius, halfLength: half }, pos, rot, material, density: 300 };
  };
  const both = (part: (side: number) => Part[]): Part[] => [-1, 1].flatMap(part);

  // Everything is written down in the coordinates of the standing vehicle. The ballast lies in the floor.
  const roof = 1.5;
  const frame = b.compound([
    box([0.3, 0.05, 1.42], [0, 0.42, 0], dark, 1500),
    box([0.54, 0.03, 0.58], [0, 0.44, 0.08], dark, 800),
    box([0.27, 0.12, 0.42], [0, 0.66, -1.04], body),
    box([0.54, 0.15, 0.04], [0, 0.67, -0.5], body),
    box([0.29, 0.13, 0.36], [0, 0.65, 1.06], body),
    ...both((s) => [
      box([0.025, 0.11, 0.58], [s * 0.54, 0.55, 0.08], body),
      tube([s * 0.52, 0.8, -0.5], [s * 0.44, roof, -0.08], 0.026, light),
      tube([s * 0.44, roof, -0.08], [s * 0.44, roof, 0.56], 0.026, light),
      tube([s * 0.52, 0.5, 0.66], [s * 0.44, roof, 0.56], 0.026, light),
      tube([s * 0.44, roof, 0.56], [s * 0.3, 0.8, 1.34], 0.026, light),
    ]),
    // A bumper with a prow, which pushes crates aside instead of taking them along.
    ...both((s) => [tube([0, 0.4, -1.66], [s * 0.5, 0.4, -1.46], 0.035, light)]),
    tube([-0.44, roof, -0.08], [0.44, roof, -0.08], 0.026, light),
    tube([-0.44, roof, 0.56], [0.44, roof, 0.56], 0.026, light),
  ], { at: [0, 0, 0], mass: MASS.frame, family, friction: 0.4 });

  const draw = (at: number, p: Vec3, q: Vec3, radius: number, material: number): void => {
    const { pos, rot, half } = between(p, q);
    b.visual(at, { type: 'cylinder', radius, halfLength: half }, { pos, rot, material });
  };
  const block = (half: Vec3, pos: Vec3, material: number, tilt = 0): void =>
    b.visual(frame, { type: 'box', half }, { pos, rot: quat.fromAxisAngle([1, 0, 0], tilt), material });
  // Windscreen frame, seats, steering wheel.
  draw(frame, [-0.5, 0.84, -0.5], [0.5, 0.84, -0.5], 0.022, light);
  for (const s of [-1, 1]) {
    block([0.19, 0.05, 0.22], [s * 0.25, 0.56, 0.12], leather, -0.1);
    block([0.19, 0.28, 0.05], [s * 0.25, 0.84, 0.42], leather, 0.22);
    block([0.1, 0.06, 0.04], [s * 0.25, 1.17, 0.5], leather, 0.22);
  }
  const wheelTilt = quat.fromAxisAngle([1, 0, 0], 1.05);
  b.visual(frame, { type: 'torus', radius: 0.14, tube: 0.014 }, { pos: [-0.25, 0.9, -0.24], rot: wheelTilt, material: dark });
  draw(frame, [-0.25, 0.9, -0.24], [-0.25, 0.74, -0.5], 0.014, dark);
  // Lamps on the nose, two more on the roof, red ones at the back.
  const lamp = (x: number, y: number, z: number, radius: number, material: number, way: number): void => {
    draw(frame, [x, y, z], [x, y, z - way * 0.07], radius * 1.15, dark);
    draw(frame, [x, y, z], [x, y, z + way * 0.012], radius, material);
  };
  for (const s of [-1, 1]) {
    lamp(s * 0.17, 0.68, -1.53, 0.075, glow, -1);
    lamp(s * 0.18, roof + 0.07, -0.15, 0.05, glow, -1);
    lamp(s * 0.22, 0.68, 1.49, 0.04, stop, 1);
  }
  // The nose: a raised lid, the grille.
  block([0.22, 0.02, 0.34], [0, 0.785, -1.0], body);
  for (const y of [0.6, 0.64, 0.68, 0.72]) block([0.075, 0.009, 0.012], [0, y, -1.462], dark);
  for (const s of [-1, 1]) draw(frame, [s * 0.2, 0.42, -1.4], [s * 0.2, 0.4, -1.58], 0.025, light);
  // Luggage: a rolled blanket and the spare wheel.
  draw(frame, [-0.27, 0.87, 0.9], [0.27, 0.87, 0.9], 0.09, canvas);
  for (const x of [-0.16, 0.16]) draw(frame, [x - 0.015, 0.87, 0.9], [x + 0.015, 0.87, 0.9], 0.094, leather);

  /** The look of a wheel: its tyre with lugs, the rim and its spokes. */
  const dress = (at: number, centre: Vec3, axis: Vec3, side: number): void => {
    const turn = quat.fromTo([0, 1, 0], v3.scale(axis, side));
    const put = (shape: Parameters<SceneBuilder['visual']>[1], pos: Vec3, rot: ReturnType<typeof quat.identity>, material: number): void =>
      b.visual(at, shape, { pos: v3.add(centre, quat.rotate(turn, pos)), rot: quat.mul(turn, rot), material });
    const still = quat.identity(), shoulder = 0.06, r = WHEEL - 0.012;
    put({ type: 'cylinder', radius: r, halfLength: WIDTH - shoulder }, [0, 0, 0], still, tyre);
    for (const s of [-1, 1]) put({ type: 'torus', radius: r - shoulder, tube: shoulder }, [0, s * (WIDTH - shoulder), 0], still, tyre);
    put({ type: 'cylinder', radius: 0.27, halfLength: WIDTH - 0.045 }, [0, 0, 0], still, tyre);
    // Two rows of lugs, one set between the other.
    const lugs = 13;
    for (let i = 0; i < 2 * lugs; i++) {
      const s = i % 2 === 0 ? -1 : 1, spin = quat.fromAxisAngle([0, 1, 0], (i * Math.PI) / lugs);
      put({ type: 'box', half: [0.016, 0.055, 0.026] }, quat.rotate(spin, [WHEEL - 0.016, s * 0.058, 0]), quat.mul(spin, quat.fromAxisAngle([1, 0, 0], s * 0.35)), tyre);
    }
    put({ type: 'torus', radius: 0.215, tube: 0.022 }, [0, WIDTH - 0.03, 0], still, light);
    for (let i = 0; i < 5; i++) {
      const spin = quat.fromAxisAngle([0, 1, 0], (i * 2 * Math.PI) / 5);
      put({ type: 'box', half: [0.1, 0.012, 0.026] }, quat.rotate(spin, [0.11, WIDTH - 0.03, 0]), spin, light);
    }
    put({ type: 'cylinder', radius: 0.055, halfLength: 0.03 }, [0, WIDTH - 0.02, 0], still, accent);
  };
  dress(frame, [0, 0.9, 1.56], [0, 0, 1], 1);
  draw(frame, [0, 0.72, 1.4], [0, 0.9, 1.5], 0.03, dark);

  const wheels: Wheel[] = [], ties: Tie[] = [];
  const swing = Math.asin(TRAVEL / (PIN - LOWER.inner));
  for (const side of [-1, 1]) {
    for (const end of [-1, 1]) {
      const z = end * AXLE;
      const at = (x: number, y: number, dz = 0): Vec3 => [side * x, y, z + dz];
      /** An arm: a tube to either side of the axle, which meet at the ball joint. */
      const arm = (inner: number, y: number, spread: number, radius: number): number => {
        const tip = at(PIN, y);
        const id = b.box([(PIN - inner) / 2, 0.02, spread], { at: at((PIN + inner) / 2, y), mass: MASS.arm, mask: 0, group: 0, visible: false, family });
        const own = (p: Vec3): Vec3 => v3.sub(p, at((PIN + inner) / 2, y));
        for (const s of [-1, 1]) draw(id, own(at(inner, y, s * spread)), own(tip), radius, accent);
        draw(id, own(at(inner, y, -spread - 0.03)), own(at(inner, y, spread + 0.03)), radius * 1.2, accent);
        return id;
      };
      const lower = arm(LOWER.inner, LOWER.y, 0.17, 0.02), upper = arm(UPPER.inner, UPPER.y, 0.13, 0.015);
      draw(lower, [side * (COIL.foot - (PIN + LOWER.inner) / 2), 0.01, -0.09], [side * (COIL.foot - (PIN + LOWER.inner) / 2), 0.01, 0.09], 0.022, accent);
      const knuckle = b.box([0.045, 0.15, 0.05], { at: at(PIN + 0.01, 0.39), mass: MASS.upright, mask: 0, group: 0, material: dark, family });
      draw(knuckle, [0, TIE.y - 0.39, 0], [-side * 0.01, TIE.y - 0.39, TIE.back], 0.018, dark);
      b.hinge(frame, lower, at(LOWER.inner, LOWER.y), [0, 0, 1], { limit: [-swing, swing] });
      b.hinge(frame, upper, at(UPPER.inner, UPPER.y), [0, 0, 1]);
      b.ball(lower, knuckle, at(PIN, LOWER.y));
      b.ball(upper, knuckle, at(PIN, UPPER.y));
      const rod = b.rod(frame, at(TIE.inner, TIE.y, TIE.back), knuckle, at(PIN, TIE.y, TIE.back), { radius: 0.014, material: accent });

      const foot = at(COIL.foot, LOWER.y + 0.02), head = at(...COIL.head), length = v3.distance(foot, head);
      const ratio = (((COIL.foot - LOWER.inner) / (PIN - LOWER.inner)) * (head[1] - foot[1])) / length;
      b.spring(frame, head, lower, foot, { ...coilFor(length, ratio), radius: 0.018, material: light });
      // The damper in the coil is drawn in two halves, one on each end.
      const middle = v3.lerp(foot, head, 0.45);
      const inArm = (p: Vec3): Vec3 => v3.sub(p, at((PIN + LOWER.inner) / 2, LOWER.y));
      draw(lower, inArm(foot), inArm(middle), 0.026, dark);
      draw(frame, v3.lerp(foot, head, 0.3), head, 0.013, dark);
      if (side > 0) {
        draw(frame, at(-COIL.head[0], COIL.head[1]), head, 0.022, light);
        for (const s of [-1, 1]) draw(frame, [s * 0.4, COIL.head[1], z], [s * 0.27, 0.5, z], 0.02, light);
      }

      // The one place where a tyre gets its shape for collisions.
      const wheel = b.sphere(WHEEL, { at: at(TRACK, WHEEL), mass: MASS.wheel, friction: end < 0 ? [1.1, 1] : [1.1, 0.75], family, visible: false });
      dress(wheel, [0, 0, 0], [1, 0, 0], side);
      const joint = b.hinge(knuckle, wheel, at(TRACK, WHEEL), [1, 0, 0], { motor: { speed: 0, maxTorque: end < 0 ? TORQUE.front : TORQUE.rear } });
      wheels.push({ joint, side, end, speed: 0 });
      if (end < 0) ties.push({ rod, side, length: tieLength(side, 0) });

      // A mudguard over the tyre, which turns and travels with it.
      const radius = WHEEL + 0.055, arcs = 7;
      for (let i = 0; i < arcs; i++) {
        const angle = -0.95 + (i * 2.0) / (arcs - 1), step = 2.0 / (arcs - 1);
        const pos: Vec3 = [side * (TRACK - PIN - 0.01), WHEEL - 0.39 + radius * Math.cos(angle), radius * Math.sin(angle)];
        b.visual(knuckle, { type: 'box', half: [WIDTH + 0.015, 0.01, radius * Math.tan(step / 2) + 0.004] }, { pos, rot: quat.fromAxisAngle([1, 0, 0], angle), material: body });
      }
      draw(knuckle, [0, 0.1, 0], [side * 0.02, radius - 0.02, 0], 0.014, dark);
    }
  }

  // The whip: four thin pieces on elastic joints, with a flag at its tip.
  const root: Vec3 = [0.3, 0.78, 1.34], piece = 0.2;
  let below = frame;
  for (let i = 0; i < 4; i++) {
    const foot: Vec3 = [root[0], root[1] + 2 * piece * i, root[2]];
    const id = b.capsule(0.011, piece, { at: v3.add(foot, [0, piece, 0]), mass: 0.12, mask: 0, group: 0, material: dark, family });
    b.weld(below, id, foot, { angularStiffness: 26 - 5 * i });
    if (i === 3) b.visual(id, { type: 'box', half: [0.006, 0.075, 0.12] }, { pos: [0, piece - 0.08, 0.13], material: accent });
    below = id;
  }

  const state = b.memory({ speed: 0, bend: 0, wheels, ties });
  const dt = DEFAULT_PARAMS.dt;
  const towards = (now: number, goal: number, rate: number): number => now + Math.max(-rate * dt, Math.min(rate * dt, goal - now));
  b.script((rt) => {
    const { x, y, action } = rt.input, s = state;
    const wanted = y > 0 ? TOP * y : REVERSE * y;
    // The stick against the way it rolls brakes; let go of, the motors slow it down.
    const slower = Math.abs(wanted) < Math.abs(s.speed) || wanted * s.speed < 0;
    s.speed = towards(s.speed, action ? 0 : wanted, action ? DRAG : !slower ? GAIN : y * s.speed < 0 ? BRAKE : COAST);
    const tightest = Math.min(1 / TURN, (GRIP * (action ? 2 : 1)) / Math.max(1, s.speed * s.speed));
    const bend = tightest * x;
    s.bend = towards(s.bend, bend, Math.abs(bend) < Math.abs(s.bend) || bend * s.bend < 0 ? CENTRE : STEER);
    // Every wheel rolls on a circle of its own about one point on the line of the rear axle.
    for (const wheel of s.wheels) {
      const across = 1 - wheel.side * TRACK * s.bend, along = wheel.end < 0 ? 2 * AXLE * s.bend : 0;
      const locked = action && wheel.end > 0;
      const goal = locked ? 0 : (-s.speed * Math.hypot(across, along)) / WHEEL;
      wheel.speed = towards(wheel.speed, goal, locked ? 120 : 60);
      rt.setMotorSpeed(wheel.joint, wheel.speed);
    }
    for (const tie of s.ties) {
      const length = tieLength(tie.side, Math.atan2(2 * AXLE * s.bend, 1 - tie.side * TRACK * s.bend));
      rt.setReelSpeed?.(tie.rod, (length - tie.length) / dt);
      tie.length = length;
    }
  });
  return frame;
}

export const rover: SceneDef = {
  id: 'rover',
  title: 'Rover',
  category: 'machines',
  caption: 'A light vehicle on double wishbones and coil springs, with a motor in every wheel. The course leads over bumps, a jump, a seesaw and a hanging bridge.',
  hint: 'Let go to brake. The faster it goes, the less it steers; the handbrake lets the tail slide.',
  keys: ['w', 'a', 's', 'd', ' '],
  controls: {
    left: { x: { label: 'Steering', ends: ['left', 'right'] }, y: { label: 'Throttle', ends: ['brake, reverse', 'forward'] } },
    action: 'Handbrake',
    triggers: 'left',
  },
  build() {
    const b = new SceneBuilder();
    b.params({ substeps: 2 });
    floor(b, [0.77, 0.67, 0.52], 0.9);
    const frame = vehicle(b);
    course(b);
    b.follow(frame, true);
    b.camera({ target: [0, 0.75, 0], distance: 8, yaw: 0.3, pitch: 0.3 });
    return b.build();
  },
};
