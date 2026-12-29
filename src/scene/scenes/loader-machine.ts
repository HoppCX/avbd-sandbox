// The machine of the scene "Track loader", after the crawler loaders of the 1960s: two tracks of hinged shoes, a boom with parallel arms and a bucket,
// all of it moved by the sprockets and by four hydraulic cylinders. It faces -Z, so that +X is its right-hand side.

import type { Part, SceneBuilder } from '../builder.ts';
import type { SceneRuntime, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';
import { paint } from './common.ts';

/** Metres forward and up. */
type Point = readonly [number, number];

const X: Vec3 = [1, 0, 0];
const AHEAD: Vec3 = [0, 0, -1];

// ------------------------------------------------------------------------------------------------------------------------------------------- tracks

/** Length of a shoe from hinge to hinge. */
const PITCH = 0.2;
/** Shoes on the upper and on the lower run between the axles, and steps by which the track turns round at either end. */
const RUN = 10;
const TURNS = 6;
/** Radius on which the shoes fit round sprocket and idler as a polygon round its inscribed circle: the track closes without any play. */
const WHEEL = PITCH / 2 / Math.tan(Math.PI / 2 / TURNS);
const AXLE = (RUN * PITCH) / 2;
/** Half the distance from track to track, and half the width of a shoe. */
const GAUGE = 0.72;
const SHOE = 0.19;
const PLATE = 0.022;
const GROUSER = 0.02;
/** Height of both axles. */
const HUB = WHEEL + 2 * PLATE + 2 * GROUSER;
const ROLLER = 0.1;
/** The rollers stand a little lower than sprocket and idler, which are also smaller than the track allows for: a track that carried the machine on its
 * two ends would hardly turn. */
const PROUD = 0.002;
const LOOSER = 0.008;
/** Half the width of the guide on the track frame, and the play that the horns of the shoes have beside it. */
const GUIDE = 0.075;
const PLAY = 0.004;

/** Collision groups. Inside the machine only pad and wheel meet, and horn and guide; loose things (group 1) meet body and pads. */
const LOOSE = 1, PADS = 2, WHEELS = 4, HORNS = 8, GUIDES = 16, BODY = 32;

/** N m on each sprocket. */
const TORQUE = 20_000;
/** m/s straight ahead, what steering adds to one track and takes from the other, and the change of either per second. */
const SPEED = 1.9;
const STEER = 1.2;
const PACE_RAMP = 2.4;
const STEER_RAMP = 6;

// --------------------------------------------------------------------------------------------------------------------------------- boom and bucket

/** Pins of the boom on the chassis, and of the bucket on the boom, with the arms down. */
const SHOULDER: Point = [0.02, 1.64];
const WRIST: Point = [1.8, 0.3];
const ELBOW: Point = [1.3, 1.36];
/** Lift cylinder: on the chassis and on the boom. */
const LIFT_FOOT: Point = [0.12, 1.02];
const LIFT_HEAD: Point = [1.12, 1.3];
/** Tilt cylinder: on the boom and on the back of the bucket. */
const TILT_FOOT: Point = [0.52, 1.56];
const TILT_HEAD: Point = [1.84, 0.63];
const ARMS = 0.7;
const TILTS = 0.53;

/** How far the arms rise from where they are built, and how far the bucket tips against the horizon, radians. Nose up is positive. */
const RISE = 1.13;
const CROWD = 0.6;
const DUMP = -0.8;
/** rad/s, and the change per second. */
const LIFTING = 0.42;
const TIPPING = 0.95;
const LIFT_RAMP = 1.2;
const TIP_RAMP = 4;

const turned = ([f, u]: Point, [cf, cu]: Point, angle: number): Point => {
  const c = Math.cos(angle), s = Math.sin(angle), x = f - cf, y = u - cu;
  return [cf + c * x - s * y, cu + s * x + c * y];
};
const span = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** Lengths of the cylinders with the arms raised by `rise`, and with the bucket tipped by `tip` against the horizon. */
const liftLength = (rise: number): number => span(LIFT_FOOT, turned(LIFT_HEAD, SHOULDER, rise));
const tiltLength = (rise: number, tip: number): number => span(TILT_FOOT, turned(TILT_HEAD, WRIST, tip - rise));

export interface Loader {
  chassis: number;
  boom: number;
  bucket: number;
  shoes: number[];
  sprockets: number[];
}

/** Builds the loader with the middle of its tracks over the origin, and adds the script that drives it. */
export function loader(b: SceneBuilder): Loader {
  const paintwork = paint(b, 'ochre', { roughness: 0.42, metalness: 0.1 });
  const iron = paint(b, 'charcoal', { roughness: 0.7, metalness: 0.3 });
  const bright = paint(b, 'chalk', { roughness: 0.2, metalness: 0.85 });
  const accent = paint(b, 'vermilion', { roughness: 0.45, metalness: 0.1 });

  const at = ([f, u]: Point, x = 0): Vec3 => [x, u, -f];
  const lying = quat.fromTo([0, 1, 0], X);
  const pitched = (angle: number): ReturnType<typeof quat.fromAxisAngle> => quat.fromAxisAngle(X, angle);
  const box = (half: Vec3, p: Point, x = 0, angle = 0, extra: Partial<Part> = {}): Part => ({ shape: { type: 'box', half }, pos: at(p, x), rot: pitched(angle), ...extra });
  /** A bar of the given half width and half height from one point to another. */
  const bar = (p: Point, q: Point, width: number, height: number, x: number, extra: Partial<Part> = {}): Part =>
    box([width, height, span(p, q) / 2], [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], x, Math.atan2(q[1] - p[1], q[0] - p[0]), extra);
  const solid = { group: BODY, mask: LOOSE };
  const origin: Vec3 = [0, 0, 0];
  /** Shapes that are only drawn. */
  const show = (body: number, material: number, ...parts: Part[]): void => { for (const p of parts) b.visual(body, p.shape, { ...p, material }); };
  const rod = (body: number, p: Point, q: Point, x: number, radius: number, material: number): void => {
    const along = quat.fromTo([0, 1, 0], v3.sub(at(q), at(p)));
    b.visual(body, { type: 'cylinder', radius, halfLength: span(p, q) / 2 }, { pos: v3.lerp(at(p, x), at(q, x), 0.5), rot: along, material });
  };
  /** A drawn drum across the machine. */
  const drum = (body: number, p: Point, x: number, radius: number, halfLength: number, material: number): void =>
    b.visual(body, { type: 'cylinder', radius, halfLength }, { pos: at(p, x), rot: lying, material });

  // Chassis: belly, engine, the towers that carry the boom, and the platform with its canopy.
  const chassis = b.compound([
    box([0.4, 0.17, 1.2], [-0.02, 0.72], 0, 0, { density: 4 }),
    box([0.33, 0.24, 0.56], [0.72, 1.12]),
    box([0.42, 0.14, 0.5], [-0.72, 0.98], 0, 0, { density: 2 }),
    ...[-1, 1].map((s) => box([0.035, 0.36, 0.15], [0.03, 1.32], s * 0.6, 0.12)),
    box([0.6, 0.05, 0.09], [0.06, 0.98]),
    box([0.5, 0.025, 0.56], [-0.6, 2.13], 0, 0, { density: 0.2 }),
  ], { at: origin, density: 1, mass: 2700, material: paintwork, ...solid });

  // The hood with its grille, louvres, lamps and pipes.
  show(chassis, iron, box([0.27, 0.19, 0.012], [1.284, 1.1]), box([0.17, 0.045, 0.05], [0.0, 1.41]));
  for (let i = 0; i < 5; i++) show(chassis, paintwork, box([0.27, 0.008, 0.016], [1.29, 0.97 + 0.065 * i]));
  for (const s of [-1, 1]) {
    for (let i = 0; i < 5; i++) show(chassis, iron, box([0.004, 0.09, 0.018], [0.5 + 0.09 * i, 1.12], s * 0.331));
    drum(chassis, SHOULDER, s * 0.655, 0.075, 0.09, iron);
    drum(chassis, LIFT_FOOT, s * 0.67, 0.05, 0.1, iron);
    b.visual(chassis, { type: 'sphere', radius: 0.055 }, { pos: at([1.27, 1.33], s * 0.24), material: bright });
  }
  rod(chassis, [0.95, 1.36], [0.95, 1.72], 0.14, 0.035, iron);
  rod(chassis, [0.95, 1.72], [0.9, 1.8], 0.14, 0.035, iron);
  rod(chassis, [0.6, 1.36], [0.6, 1.52], -0.14, 0.03, iron);
  rod(chassis, [0.6, 1.5], [0.6, 1.6], -0.14, 0.065, paintwork);
  // Where the driver sits: seat, levers, the posts of the canopy, tank and mudguards.
  show(chassis, iron, box([0.21, 0.055, 0.2], [-0.62, 1.23]), box([0.21, 0.2, 0.045], [-0.85, 1.44], 0, 0.16), box([0.36, 0.16, 0.012], [-1.225, 0.74]));
  for (const s of [-1, 1]) {
    rod(chassis, [-0.14, 1.1], [-0.24, 1.44], s * 0.1, 0.012, bright);
    b.visual(chassis, { type: 'sphere', radius: 0.026 }, { pos: at([-0.245, 1.45], s * 0.1), material: accent });
    for (const [foot, head] of [[-0.12, -0.12], [-1.08, -1.08]] as const) show(chassis, iron, bar([foot, 0.95], [head, 2.11], 0.03, 0.03, s * 0.44));
    show(chassis, paintwork, box([0.21, 0.014, 0.42], [-0.72, 0.985], s * 0.7), box([0.07, 0.11, 0.28], [-0.74, 1.23], s * 0.36));
  }
  show(chassis, paintwork, box([0.34, 0.2, 0.13], [-1.14, 1.2]));

  // A wheel of a track rolls on the inner faces of its shoes. This is the one place that says with what.
  // The friction stands for the teeth of the sprocket, which are only drawn.
  const wheel = (p: Point, x: number, radius: number, mass: number): number =>
    b.capsule(radius, GUIDE - 0.02, { at: at(p, x), rot: lying, mass, friction: 4, group: WHEELS, mask: PADS, visible: false });

  const shoes: number[] = [];
  const sprockets: number[] = [];
  const frames: number[] = [];
  for (const side of [-1, 1]) {
    const x = side * GAUGE;
    // The track frame swings about the axle of the sprocket.
    const inner = HUB - WHEEL;
    const frame = b.compound([
      box([0.1, 0.09, 0.8], [0.02, HUB - 0.04], x, 0, { ...solid, material: paintwork }),
      box([GUIDE, WHEEL - 0.004, AXLE], [0, HUB], x, 0, { group: GUIDES, mask: HORNS, friction: 0.1, visible: false, density: 0 }),
      ...[-1, 1].map((end) => box([GUIDE, 0.25, 0.25], [end * AXLE, HUB], x, Math.PI / 4, { group: GUIDES, mask: HORNS, friction: 0.1, visible: false, density: 0 })),
    ], { at: origin, density: 1, mass: 330 });
    frames.push(frame);
    b.hinge(chassis, frame, at([-AXLE, HUB], x), X);

    const sprocket = wheel([-AXLE, HUB], x, WHEEL - LOOSER, 110);
    b.visual(sprocket, { type: 'cylinder', radius: WHEEL - 0.05, halfLength: 0.035 }, { material: iron });
    b.visual(sprocket, { type: 'cylinder', radius: 0.17, halfLength: SHOE - 0.02 }, { material: paintwork });
    b.visual(sprocket, { type: 'cylinder', radius: 0.06, halfLength: SHOE + 0.01 }, { material: iron });
    for (let i = 0; i < 2 * TURNS; i++) {
      const angle = (i * Math.PI) / TURNS, r = WHEEL - 0.05;
      b.visual(sprocket, { type: 'box', half: [0.022, 0.033, 0.03] }, { pos: [r * Math.cos(angle), 0, r * Math.sin(angle)], rot: quat.fromAxisAngle([0, 1, 0], -angle), material: iron });
    }
    sprockets.push(b.hinge(frame, sprocket, at([-AXLE, HUB], x), X, { motor: { speed: 0, maxTorque: TORQUE } }));
    // The idler sits on a slide. A spring behind it keeps the track taut.
    const yoke = b.box([0.12, 0.05, 0.1], { at: at([AXLE - 0.05, HUB], x), mass: 40, group: BODY, mask: 0, material: iron });
    b.slider(frame, yoke, at([AXLE, HUB], x), AHEAD, { limit: [-0.03, 0.06] });
    const force = 40_000, stiffness = 400_000, seat = at([AXLE - 0.55, HUB], x), end = at([AXLE - 0.1, HUB], x);
    b.spring(frame, seat, yoke, end, { stiffness, damping: 15_000, rest: v3.distance(seat, end) + force / stiffness, radius: 0.05, material: bright });
    const idler = wheel([AXLE, HUB], x, WHEEL - LOOSER, 110);
    b.hinge(yoke, idler, at([AXLE, HUB], x), X);
    b.visual(idler, { type: 'cylinder', radius: WHEEL - LOOSER, halfLength: 0.045 }, { material: iron });
    b.visual(idler, { type: 'cylinder', radius: WHEEL - 0.09, halfLength: 0.07 }, { material: paintwork });
    b.visual(idler, { type: 'cylinder', radius: 0.08, halfLength: SHOE - 0.03 }, { material: iron });
    for (const i of [-2, -1, 0, 1, 2]) {
      const p: Point = [0.27 * i, inner + ROLLER - PROUD], roller = wheel(p, x, ROLLER, 22);
      b.hinge(frame, roller, at(p, x), X);
      b.visual(roller, { type: 'cylinder', radius: ROLLER, halfLength: GUIDE - 0.005 }, { material: iron });
      b.visual(roller, { type: 'cylinder', radius: 0.05, halfLength: SHOE - 0.03 }, { material: paintwork });
    }
    const carrier: Point = [0, HUB + WHEEL - 0.07];
    const top = wheel(carrier, x, 0.07, 12);
    b.hinge(frame, top, at(carrier, x), X);
    b.visual(top, { type: 'cylinder', radius: 0.07, halfLength: GUIDE - 0.005 }, { material: iron });
    show(frame, iron, box([0.03, 0.12, 0.04], [0, HUB + 0.13], x));

    // Shoe by shoe round the loop: along the ground to the idler, round it, back above the rollers and round the sprocket.
    const step = Math.PI / TURNS;
    const loop: { p: Point; angle: number }[] = [];
    for (let i = 0; i <= RUN; i++) loop.push({ p: [-AXLE + i * PITCH, HUB - WHEEL], angle: 0 });
    for (let i = 1; i < TURNS; i++) loop.push({ p: [AXLE + WHEEL * Math.sin(i * step), HUB - WHEEL * Math.cos(i * step)], angle: i * step });
    for (let i = 0; i <= RUN; i++) loop.push({ p: [AXLE - i * PITCH, HUB + WHEEL], angle: Math.PI });
    for (let i = 1; i < TURNS; i++) loop.push({ p: [-AXLE - WHEEL * Math.sin(i * step), HUB + WHEEL * Math.cos(i * step)], angle: Math.PI + i * step });
    const chain = loop.map(({ p, angle }) => {
      const pad = { group: PADS, mask: LOOSE | WHEELS, friction: 0.9, material: iron };
      return b.compound([
        { shape: { type: 'box', half: [SHOE, PLATE, PITCH / 2 - 0.004] }, pos: [0, -PLATE, 0], ...pad },
        { shape: { type: 'box', half: [SHOE, GROUSER, 0.012] }, pos: [0, -2 * PLATE - GROUSER, 0.06], ...pad },
        ...[-1, 1].map((s): Part => ({
          shape: { type: 'box', half: [0.014, 0.035, 0.085] }, pos: [s * (GUIDE + PLAY + 0.014), 0.035, 0], group: HORNS, mask: GUIDES, friction: 0.1, material: iron,
        })),
      ], { at: at(p, x), rot: pitched(angle), mass: 17 });
    });
    for (let i = 0; i < chain.length; i++) {
      b.hinge(chain[i]!, chain[(i + 1) % chain.length]!, b.worldPoint(chain[i]!, [0, 0, -PITCH / 2]), X);
    }
    shoes.push(...chain);
  }

  // An equaliser bar rests on both frames and turns about a pin under the engine: the tracks follow the ground and the chassis takes the mean.
  const rest: Point = [0.62, HUB + 0.2];
  const equaliser = b.box([GAUGE + 0.05, 0.035, 0.05], { at: at(rest), mass: 60, material: iron, ...solid });
  b.hinge(chassis, equaliser, at(rest), AHEAD);
  for (const [i, side] of [-1, 1].entries()) b.rod(equaliser, at(rest, side * GAUGE), frames[i]!, at([rest[0], HUB + 0.05], side * GAUGE), { radius: 0.03, material: bright });

  // The boom: two bent arms and the tube between them.
  const boom = b.compound([
    ...[-1, 1].flatMap((s) => [bar(SHOULDER, ELBOW, 0.04, 0.09, s * ARMS), bar(ELBOW, WRIST, 0.04, 0.085, s * ARMS)]),
    box([ARMS, 0.06, 0.06], [1.42, 1.1]),
  ], { at: origin, density: 1, mass: 260, material: accent, ...solid });
  b.hinge(chassis, boom, at(SHOULDER), X);

  // The bucket: floor with a cutting edge, a sloping and an upright back, and cheeks.
  const WIDE = 0.98;
  const steel = { friction: 0.45 };
  const bucket = b.compound([
    box([WIDE, 0.016, 0.36], [2.24, 0.036]),
    box([WIDE, 0.012, 0.09], [2.66, 0.03], 0, 0, { material: iron }),
    bar([1.9, 0.034], [1.75, 0.22], WIDE, 0.016, 0),
    bar([1.75, 0.2], [1.82, 0.74], WIDE, 0.016, 0),
    bar([1.81, 0.73], [1.92, 0.79], WIDE, 0.014, 0),
    ...[-1, 1].flatMap((s) => [
      box([0.014, 0.12, 0.41], [2.2, 0.15], s * (WIDE - 0.014)),
      box([0.014, 0.16, 0.14], [1.94, 0.33], s * (WIDE - 0.014)),
      bar([1.82, 0.6], [2.42, 0.2], 0.014, 0.13, s * (WIDE - 0.014)),
    ]),
  ], { at: origin, density: 1, mass: 300, material: accent, ...steel, ...solid });
  b.hinge(boom, bucket, at(WRIST), X);
  for (let i = -3; i <= 3; i++) show(bucket, iron, box([0.035, 0.02, 0.09], [2.76, 0.04], i * 0.31, 0.06));
  for (const s of [-1, 1]) {
    show(bucket, accent, bar([1.8, 0.26], TILT_HEAD, 0.018, 0.07, s * (TILTS - 0.075)), bar([1.8, 0.26], TILT_HEAD, 0.018, 0.07, s * (TILTS + 0.075)));
    drum(boom, WRIST, s * ARMS, 0.06, 0.075, iron);
    drum(boom, ELBOW, s * ARMS, 0.09, 0.041, accent);
    drum(boom, LIFT_HEAD, s * ARMS, 0.05, 0.08, iron);
    drum(boom, TILT_FOOT, s * (TILTS + 0.07), 0.045, 0.12, iron);
    drum(bucket, TILT_HEAD, s * TILTS, 0.035, 0.11, iron);
  }

  // A cylinder is a rod whose length the script sets. Its barrel and piston slide in each other between the same two pins, and carry nothing.
  const cylinder = (a: number, foot: Point, c: number, head: Point, x: number, radius: number, stroke: readonly [number, number]): number => {
    const length = span(foot, head), angle = Math.atan2(head[1] - foot[1], head[0] - foot[0]), axis = quat.rotate(pitched(angle), AHEAD);
    const along = (d: number): Point => [foot[0] + d * Math.cos(angle), foot[1] + d * Math.sin(angle)];
    const upright = quat.fromTo([0, 1, 0], axis), empty = { group: BODY, mask: 0, visible: false, mass: 9 };
    const barrel = b.capsule(radius, stroke[0] / 2, { at: at(along(stroke[0] / 2), x), rot: upright, ...empty });
    const piston = b.capsule(radius, stroke[0] / 2, { at: at(along(length - stroke[0] / 2), x), rot: upright, ...empty });
    b.visual(barrel, { type: 'cylinder', radius, halfLength: stroke[0] / 2 - 0.05 }, { material: iron });
    b.visual(barrel, { type: 'cylinder', radius: radius * 1.18, halfLength: 0.035 }, { pos: [0, stroke[0] / 2 - 0.06, 0], material: paintwork });
    b.visual(piston, { type: 'cylinder', radius: radius * 0.55, halfLength: stroke[0] / 2 }, { material: bright });
    b.hinge(a, barrel, at(foot, x), X);
    b.slider(barrel, piston, at(along(length / 2), x), axis);
    b.ball(piston, c, at(head, x));
    return b.rod(a, at(foot, x), c, at(head, x));
  };
  const lifts = [-1, 1].map((s) => cylinder(chassis, LIFT_FOOT, boom, LIFT_HEAD, s * ARMS, 0.055, [liftLength(0), liftLength(RISE)]));
  const tilts = [-1, 1].map((s) => cylinder(boom, TILT_FOOT, bucket, TILT_HEAD, s * TILTS, 0.045, [tiltLength(0, CROWD), tiltLength(RISE, DUMP)]));

  const { dt } = DEFAULT_PARAMS;
  /** Speeds of the tracks, m/s; angles of boom and bucket with their speeds. */
  const state = b.memory({ pace: 0, steer: 0, rise: 0, rising: 0, tip: 0, tipping: 0 });
  const toward = (now: number, goal: number, most: number): number => now + Math.max(-most * dt, Math.min(most * dt, goal - now));
  /** The speed at which one can still stop at the end of the way. */
  const braked = (speed: number, now: number, lo: number, hi: number, ramp: number): number => {
    const free = (way: number): number => Math.max(0, Math.sqrt(2 * ramp * Math.max(0, way)) - ramp * dt);
    return Math.max(-free(now - lo), Math.min(free(hi - now), speed));
  };
  b.script((rt: SceneRuntime) => {
    const { x, y } = rt.input, rx = rt.input.right?.x ?? 0, ry = rt.input.right?.y ?? 0;
    state.pace = toward(state.pace, SPEED * y, PACE_RAMP);
    state.steer = toward(state.steer, STEER * (1 - 0.35 * Math.abs(y)) * x, STEER_RAMP);
    // Rolling toward -Z turns a wheel negatively about +X.
    for (const [i, side] of [-1, 1].entries()) rt.setMotorSpeed(sprockets[i]!, (side * state.steer - state.pace) / WHEEL);
    const before = { ...state };
    state.rising = toward(state.rising, braked(LIFTING * ry, state.rise, 0, RISE, LIFT_RAMP), LIFT_RAMP);
    state.rise += state.rising * dt;
    state.tipping = toward(state.tipping, braked(-TIPPING * rx, state.tip, DUMP, CROWD, TIP_RAMP), TIP_RAMP);
    state.tip += state.tipping * dt;
    // The tilt cylinders give way as the arms rise, so that the bucket keeps its angle.
    const lift = (liftLength(state.rise) - liftLength(before.rise)) / dt;
    const tilt = (tiltLength(state.rise, state.tip) - tiltLength(before.rise, before.tip)) / dt;
    for (const rod of lifts) rt.setReelSpeed?.(rod, lift);
    for (const rod of tilts) rt.setReelSpeed?.(rod, tilt);
  });

  return { chassis, boom, bucket, shoes, sprockets };
}
