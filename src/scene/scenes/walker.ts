// Beach animals after Theo Jansen. Each half of an animal has a crank of its own, and every pin of a crank drives one leg
// before it and one behind. Turned at different speeds, the two cranks steer the animal like the tracks of a digger.

import { SceneBuilder, type Part } from '../builder.ts';
import type { SceneDef, SceneRuntime, Vec3 } from '../types.ts';
import { createRng, type Rng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';
import { floor, integerOption, paint, paints, read, type Pigment } from './common.ts';
import { PIVOT, REACH, legAt, type Point } from './walker-leg.ts';

const HERD = integerOption('herd', 'Animals', 1, 6, 3);

// Lengths of an animal are in units of its leg (walker-leg.ts).
/** Pins per crank, a third of a turn apart, so that a leg takes over the moment another lifts. */
const PINS = 3;
/** From the plane of one pair of legs to the next. */
const PITCH = 17;
const HALF_WIDTH = PINS * PITCH + 4;
const ROD = 1.15;
const FOOT = 2.6;
/** The backbone, which carries the sail, passes above the knees. */
const SPINE: readonly Point[] = [[-100, 38], [-56, 53], [0, 60], [56, 53], [100, 38]];

/** Metres per unit for the first animal and for its young. */
const GROWN = 0.02;
const YOUNG = 0.013;
/** Where they start, m. All get the same orders, so the distances between them stay as they are. */
const PLACES: readonly (readonly [number, number])[] = [[0, 0], [-1.2, 4.2], [-3.2, -4], [-4.9, 1.9], [2.8, 6.8], [-6.2, -2.2]];
const SAILS: readonly Pigment[] = ['vermilion', 'ochre', 'teal', 'cerulean', 'rose', 'moss'];

/** Speed of the first animal's cranks at an easy walk, rad/s, and how fast it may change, rad/s per second. */
const WALK = 2.4;
const RAMP = 4;
/** Difference between a crank and that walk at full lock, rad/s. */
const LOCK = 1.5;
/** Until someone takes the helm the herd strolls in a circle, so that it comes back to what lies about. */
const STROLL = 0.6;
/** Radius of that circle as measured, m. */
const ROUND = 10.5;
/** m/s^2 */
const BREEZE = 7;

const RIBS = 7;

interface Look { rod: number; frame: number; crank: number; joint: number; sail: number }
interface Animal { frame: number; motors: number[]; unit: number }

const mix = (p: Point, q: Point, t: number): Point => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];

/** Point of the spine at s = 0 (tail) .. 1 (head). */
function onSpine(s: number): Point {
  const x = Math.min(SPINE.length - 1.0001, s * (SPINE.length - 1));
  const i = Math.floor(x);
  return mix(SPINE[i]!, SPINE[i + 1]!, x - i);
}

/** The sail is a fan of ribs like the back of a lizard. t = 0 at its foot, 1 at its edge, which hangs in scallops between the ribs. */
function onSail(s: number, t: number): Point {
  const [x, y] = onSpine(0.17 + 0.66 * s);
  const angle = Math.PI * (0.78 - 0.54 * s);
  const between = Math.abs(Math.sin(Math.PI * s * (RIBS - 1)));
  const length = (54 + 40 * Math.sin(Math.PI * (0.12 + 0.76 * s))) * (1 - 0.1 * between);
  return [x + Math.cos(angle) * (5 + length * t), y + Math.sin(angle) * (5 + length * t)];
}

function animal(b: SceneBuilder, look: Look, at: Vec3, unit: number): Animal {
  const family = b.newFamily();
  /** Animals face -Z, so that +X is their right-hand side. */
  const world = ([forward, up]: Point, right: number): Vec3 => v3.add(at, v3.scale([right, up + REACH + FOOT, -forward], unit));
  const axis: Vec3 = [1, 0, 0];
  const acrossIt = quat.fromTo([0, 1, 0], axis);

  type Line = readonly [Vec3, Vec3];
  const tube = ([p, q]: Line, radius: number, material: number): Part => ({
    shape: { type: 'capsule', radius: radius * unit, halfLength: v3.distance(p, q) / 2 },
    pos: v3.lerp(p, q, 0.5),
    rot: quat.fromTo([0, 1, 0], v3.sub(q, p)),
    material,
  });
  /** A body of parts given in world space. Heavy legs under a light frame are easier on the hinges. */
  const assemble = (parts: Part[], density = 1600): number => b.compound(parts, { at: [0, 0, 0], density, family });
  const drum = (body: number, p: Vec3, radius: number, halfLength: number, material: number): void => {
    b.visual(body, { type: 'cylinder', radius: radius * unit, halfLength: halfLength * unit }, { pos: p, rot: acrossIt, material });
  };

  // The frame: three trusses across the axle, tied together by the pivots of the legs and by the spine.
  const pivots: readonly Point[] = [PIVOT, [-PIVOT[0], PIVOT[1]]];
  const beams: Line[] = [];
  for (const right of [-HALF_WIDTH, 0, HALF_WIDTH]) {
    const crown = world(SPINE[2]!, right * 0.45);
    for (const p of pivots) beams.push([world(p, right), world([0, 0], right)], [world(p, right), crown]);
    beams.push([world([0, 0], right), crown]);
  }
  for (const p of pivots) beams.push([world(p, -HALF_WIDTH), world(p, HALF_WIDTH)]);
  beams.push([world(SPINE[2]!, -HALF_WIDTH * 0.45), world(SPINE[2]!, HALF_WIDTH * 0.45)]);
  for (let i = 0; i + 1 < SPINE.length; i++) beams.push([world(SPINE[i]!, 0), world(SPINE[i + 1]!, 0)]);
  const ribs = Array.from({ length: RIBS }, (_, i): Line => [world(onSail(i / (RIBS - 1), -0.05), 0), world(onSail(i / (RIBS - 1), 1.02), 0)]);
  const frame = assemble([...beams.map((l) => tube(l, 1.4, look.frame)), ...ribs.map((l) => tube(l, 0.7, look.frame))], 500);
  for (const right of [-HALF_WIDTH, 0, HALF_WIDTH]) drum(frame, world([0, 0], right), 3.4, 1.6, look.joint);

  const motors = [-1, 1].map((side) => {
    const pins = Array.from({ length: PINS }, (_, i) => ({ right: side * (i + 0.62) * PITCH, angle: (2 * Math.PI * (i + (side < 0 ? 0.5 : 0))) / PINS }));
    // The crank: a pin for each pair of legs, webs from the axis to the pins and journals between the webs.
    const reach = 0.36 * PITCH;
    const shaft = assemble(pins.map(({ right, angle }) => {
      const pin = legAt(angle, -1).crank;
      return tube([world(pin, right - reach), world(pin, right + reach)], 1.5, look.crank);
    }), 2000);
    for (const { right, angle } of pins) {
      const pin = legAt(angle, -1).crank;
      for (const end of [-1, 1]) {
        const web = tube([world([0, 0], right + end * reach), world(pin, right + end * reach)], 1.5, look.crank);
        b.visual(shaft, web.shape, web);
        const journal = tube([world([0, 0], right + end * reach), world([0, 0], right + end * 0.5 * PITCH)], 1.5, look.crank);
        b.visual(shaft, journal.shape, journal);
      }
    }
    const motor = b.hinge(frame, shaft, world([0, 0], side * HALF_WIDTH), axis, { motor: { speed: 0, maxTorque: 4e9 * unit ** 4 } });

    for (const { right, angle } of pins) {
      for (const way of [-1, 1] as const) {
        const leg = legAt(angle, way);
        // Rods that share a pin lie side by side on it. The hinges stay in one plane, or their loads would twist the rods.
        const layer = (k: number): number => right + (2 * way + k) * 1.15 * ROD;
        const line = (p: Point, q: Point, k: number): Part => tube([world(p, layer(k)), world(q, layer(k))], ROD, look.rod);
        const thigh = assemble([line(leg.pivot, leg.knee, 0), line(leg.knee, leg.hip, 0), line(leg.hip, leg.pivot, 0)]);
        const shin = assemble([
          line(leg.ankle, leg.heel, 0), line(leg.heel, leg.foot, 0), line(leg.foot, leg.ankle, 0),
          { shape: { type: 'sphere', radius: FOOT * unit }, pos: world(leg.foot, layer(0)), friction: 1, material: look.joint },
        ]);
        const lift = assemble([line(leg.crank, leg.knee, 1)]);
        const pull = assemble([line(leg.crank, leg.ankle, -1)]);
        const swing = assemble([line(leg.pivot, leg.ankle, 1)]);
        const tie = assemble([line(leg.hip, leg.heel, -1)]);
        const joints: [number, number, Point][] = [
          [frame, thigh, leg.pivot], [frame, swing, leg.pivot], [shaft, lift, leg.crank], [shaft, pull, leg.crank], [lift, thigh, leg.knee],
          [pull, shin, leg.ankle], [swing, shin, leg.ankle], [thigh, tie, leg.hip], [tie, shin, leg.heel],
        ];
        for (const [a, c, p] of joints) b.hinge(a, c, world(p, right), axis);
        for (const p of [leg.knee, leg.hip]) drum(thigh, world(p, layer(0)), 2, 2.4, look.joint);
        for (const p of [leg.ankle, leg.heel]) drum(shin, world(p, layer(0)), 2, 2.4, look.joint);
      }
    }
    return motor;
  });

  // The sail, tied to every rib in several places.
  const size = unit / GROWN;
  const gap = 3;
  const nx = gap * (RIBS - 1) + 1;
  const ny = unit === GROWN ? 9 : 7;
  const sail = b.cloth({
    origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], nx, ny,
    drape: (_, i, j) => world(onSail(i / (nx - 1), j / (ny - 1)), 0),
    mass: 1.1 * size ** 2, radius: 0.02 * size, stretch: 1200 * size, shear: 350 * size, bend: 0, damping: 0.05 * size, material: look.sail, family,
  });
  for (let i = 0; i < nx; i += gap) {
    for (let j = 0; j < ny; j += 2) b.ball(frame, sail.at(i, j), b.position(sail.at(i, j)));
  }
  return { frame, motors, unit };
}

/** What the tide left: low planks to climb over, and light things to kick. */
function flotsam(b: SceneBuilder, rng: Rng): void {
  const wood = paints(b, ['umber', 'sienna', 'slate'], { roughness: 0.95, pattern: 1 });
  const crates = paints(b, ['verdigris', 'prussian', 'bone'], { roughness: 0.7, pattern: 1 });
  const balls = paints(b, ['vermilion', 'cerulean', 'ochre'], { roughness: 0.4, pattern: 5 });
  // Around the circle of the stroll, which starts at the origin and bends to the right.
  const spot = (from: number, to: number, spread: number): Vec3 => {
    const angle = rng.range(from, to);
    const r = ROUND + rng.range(-spread, spread);
    return [ROUND - r * Math.cos(angle), 0, -r * Math.sin(angle)];
  };
  for (let i = 0; i < 34; i++) {
    const [x, , z] = spot(0.35, 2 * Math.PI - 0.8, 2.4);
    const h = rng.range(0.008, 0.024);
    b.box([rng.range(0.3, 0.9), h, rng.range(0.05, 0.12)], {
      at: [x, h, z], rot: quat.fromAxisAngle([0, 1, 0], rng.range(0, Math.PI)), motion: 'static', friction: 0.9, material: rng.pick(wood),
    });
  }
  for (let i = 0; i < 10; i++) {
    const [x, , z] = spot(0.35 + 0.55 * i, 0.6 + 0.55 * i, 1.2);
    if (i % 2 === 0) b.sphere(0.24, { at: [x, 0.3, z], mass: 0.6, friction: 0.6, material: balls[(i / 2) % balls.length]! });
    else b.box([0.08, 0.08, 0.08], { at: [x, 0.12, z], density: 200, friction: 0.6, material: crates[(i >> 1) % crates.length]! });
  }
}

export const walker: SceneDef = {
  id: 'walker',
  title: 'Beach animals',
  category: 'showpieces',
  caption: 'Every leg is a loop of rods that turns the circle of a crank into a level step, in the proportions Theo Jansen found for his animals of the beach. The big one runs on 110 hinges.',
  hint: 'W and S set the pace, A and D steer. Put something in their way, or cut a rod with the knife.',
  keys: ['w', 'a', 's', 'd'],
  options: [HERD],
  build(options) {
    const count = read(options, HERD);
    const b = new SceneBuilder();
    // Loose sand: the feet have to slip a little in a bend.
    floor(b, [0.84, 0.76, 0.6], 0.4);
    const rod = paint(b, 'bone', { roughness: 0.45 });
    const crank = paint(b, 'vermilion', { roughness: 0.4 });
    const frame = paint(b, 'ochre', { roughness: 0.5 });
    const joint = paint(b, 'charcoal', { roughness: 0.6 });

    const herd = PLACES.slice(0, count).map(([x, z], i) =>
      animal(b, { rod, frame, crank, joint, sail: paint(b, SAILS[i]!, { roughness: 0.8 }) }, [x, 0, z], i === 0 ? GROWN : YOUNG));
    flotsam(b, createRng(1990));

    /** Speeds of the two cranks of the first animal. */
    const drive = b.memory({ speeds: [0, 0], steered: false }), { speeds } = drive;
    b.script((rt) => {
      const { x, y } = rt.input;
      drive.steered ||= x !== 0 || y !== 0;
      const pace = WALK * (y > 0 ? 1 + 0.4 * y : 1 + 1.7 * y);
      const turn = drive.steered ? x : STROLL;
      const step = RAMP * DEFAULT_PARAMS.dt;
      for (const half of [0, 1]) {
        // An animal that walks toward -Z turns its cranks negatively about +X. Steering right speeds up the left half.
        const target = -(pace + (half === 0 ? 1 : -1) * LOCK * turn);
        speeds[half]! += Math.max(-step, Math.min(step, target - speeds[half]!));
        // Shorter legs have to step faster.
        for (const { motors, unit } of herd) rt.setMotorSpeed(motors[half]!, (speeds[half]! * GROWN) / unit);
      }
      const at = rt.watched?.get(herd[0]!.frame);
      if (at) breeze(rt, at);
    });

    b.follow(herd[0]!.frame);
    b.params({ substeps: 4 });
    b.camera({ target: [0, 1.6, 0.5], distance: 11, yaw: 1.05, pitch: 0.16 });
    return b.build();
  },
};

/** Wind from the side in the sail of the first animal. Its fields end above the frame, so that they push nothing but cloth. */
function breeze(rt: SceneRuntime, at: Vec3): void {
  const { time } = rt;
  const middle = 110 * GROWN;
  const reach = 1.85;
  const gust = 1 + 0.35 * Math.sin(0.9 * time) + 0.2 * Math.sin(2.7 * time);
  const dt = DEFAULT_PARAMS.dt;
  rt.field({ kind: 'wind', center: [at[0], at[1] + middle, at[2]], radius: reach, strength: BREEZE * gust * dt, direction: [-1, 0, 0.35] });
  // An eddy that runs along the sail from head to tail makes it ripple.
  const along = 2 * ((0.55 * time) % 1) - 1;
  rt.field({ kind: 'wind', center: [at[0], at[1] + middle, at[2] + 1.6 * along], radius: 1, strength: 2 * BREEZE * Math.sin(5 * time) * dt, direction: [1, 0, 0] });
}
