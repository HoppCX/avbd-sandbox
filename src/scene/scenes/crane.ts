// A tower crane that stands on the ground by its own weight, a yard of heavy things to pick up, and a chimney.
//
// The jib turns on a motor. Everything that carries a load hangs on ropes that winches haul in and pay out: two pull the trolley along the jib, four
// falls lift the magnet. Places are given as an angle round the mast, clockwise as seen from above and 0 away from the viewer, and a distance from it.

import { SceneBuilder, type Part } from '../builder.ts';
import type { GripSpec, Hold, Quat, SceneDef, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';
import { floor, integerOption, onAction, paint, read } from './common.ts';

const COURSES = integerOption('courses', 'Courses of the chimney', 4, 20, 17);

/** Height of the slewing ring, and of the lower chords of the jib, on which the trolley runs. */
const RING = 8.2;
const JIB = 8.75;
/** Length of the jib and of the counter-jib from the axis of the mast. */
const LONG = 10.4;
const SHORT = 3.8;
/** Half the width of the mast. */
const MAST = 0.42;
/** Distance of the feet from the axis, along x and z. */
const FOOT = 1.65;
const APEX = 11.1;

/** How far out the trolley goes. */
const TRAVEL = [2.4, 9.6] as const;
/** Length of the falls, from the magnet just under the trolley to its face on the ground. */
const TROLLEY = JIB - 0.22;
const MAGNET = 0.62;
/**
 * Half the distances between the four falls, along the jib and across it. The same above and below: they stay parallel, so that a load swings without
 * tilting and as fast as a pendulum of their length, whatever it is. The wider apart, the harder they resist when it wants to turn.
 */
const SPREAD = [0.5, 0.42] as const;
const FALLS = [1, TROLLEY - MAGNET] as const;

/** Top speeds and accelerations: slewing in rad/s, the trolley and the hoist in m/s. */
const SLEW = { top: 0.42, ramp: 0.2 };
const RUN = { top: 1.7, ramp: 1.3 };
const HOIST = { top: 1.5, ramp: 1.6 };
/** The first so many metres of hoisting go so slowly, because the ropes may be slack and a load that is snatched up tears itself off. */
const TAKE = { way: 0.3, speed: 0.3 };
/** N m of the slewing motor. */
const TORQUE = 90_000;
/** N. What the magnet holds, dynamics included. */
const PULL = 350_000;
/** Per second: how fast the trolley and the jib go after a load that swings. A skilled driver does the same by eye. */
const CATCH = 0.75;
const DRAG = 0.12;

/** Where things stand: angle in rad, distance in m. */
const START = { angle: 0.95, out: 6.2 };
const PORTAL = { angle: 0.2, out: 6.2 };
const CHIMNEY = { angle: -0.72, out: 7.6 };
const BALL = { angle: -1.75, out: 7.2, radius: 0.5, mass: 1900 };

/** Height of a course of bricks, and how deep each sits in the one below: as deep as a resting contact is, so that the welds start without load. */
const COURSE = 0.25;
const SINK = 0.002;
/** N. */
const MORTAR = 10_000;

const spot = (angle: number, out: number, y: number): Vec3 => [out * Math.sin(angle), y, -out * Math.cos(angle)];
/** Turns +X to point away from the mast and +Z along the circle round it, clockwise. */
const facing = (angle: number): Quat => quat.fromAxisAngle([0, 1, 0], Math.PI / 2 - angle);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

/** A round bar between two points of a body, only to be looked at. */
function bar(b: SceneBuilder, body: number, from: Vec3, to: Vec3, radius: number, material: number): void {
  b.visual(body, { type: 'cylinder', radius, halfLength: v3.distance(from, to) / 2 }, {
    pos: v3.lerp(from, to, 0.5), rot: quat.fromTo([0, 1, 0], v3.sub(to, from)), material,
  });
}

/** A chimney of bricks that are welded to their neighbours, with a crown. */
function chimney(b: SceneBuilder, courses: number, brick: readonly number[], band: number): void {
  const rng = createRng(7);
  const at = spot(CHIMNEY.angle, CHIMNEY.out, 0), rot = facing(CHIMNEY.angle);
  const wide = 1.3, deep = 0.28, gap = 0.0005;
  interface Brick { id: number; lo: [number, number]; hi: [number, number] }
  const world = (x: number, y: number, z: number): Vec3 => v3.add(at, quat.rotate(rot, [x, y, z]));
  let below: Brick[] = [];
  for (let n = 0; n <= courses; n++) {
    // Each side reaches from one corner almost to the next, in the next course from the other end. The crown stands out a little.
    const crown = n === courses, h = wide / 2 + (crown ? 0.09 : 0), d = crown ? deep + 0.12 : deep;
    const y = (n + 0.5) * COURSE - (n + 1) * SINK;
    const row: Brick[] = [];
    for (let side = 0; side < 4; side++) {
      for (let i = 0; i < 2; i++) {
        const length = (2 * h - d) / 2, a = -h + i * length, mirror = n % 2 === 0 ? 1 : -1;
        const u = [mirror * a, mirror * (a + length)].sort((p, q) => p - q) as [number, number];
        const box = [[u[0], h - d], [u[1], h]] as const;
        const turned = box.map(([x, z]) => (side === 0 ? [x, z] : side === 1 ? [z, -x] : side === 2 ? [-x, -z] : [-z, x]) as [number, number]);
        const lo = [0, 1].map((k) => Math.min(turned[0]![k]!, turned[1]![k]!)) as [number, number];
        const hi = [0, 1].map((k) => Math.max(turned[0]![k]!, turned[1]![k]!)) as [number, number];
        const id = b.box([(hi[0] - lo[0]) / 2 - gap, COURSE / 2, (hi[1] - lo[1]) / 2 - gap], {
          at: world((lo[0] + hi[0]) / 2, y, (lo[1] + hi[1]) / 2), rot, density: 1500, friction: 0.8,
          material: crown || n === courses - 3 ? band : rng.pick(brick),
        });
        for (const [others, level] of [[row, y], [below, n * (COURSE - SINK)]] as const) {
          for (const o of others) {
            const from = [0, 1].map((k) => Math.max(lo[k]!, o.lo[k]!)), to = [0, 1].map((k) => Math.min(hi[k]!, o.hi[k]!));
            const x = to[0]! - from[0]!, z = to[1]! - from[1]!;
            // Side by side they share an edge, on top of each other an area.
            if (others === row ? Math.min(x, z) < -1e-6 || Math.max(x, z) < 0.05 : Math.min(x, z) < 0.05) continue;
            b.weld(o.id, id, world((from[0]! + to[0]!) / 2, level, (from[1]! + to[1]!) / 2), { breakForce: MORTAR, collide: true });
          }
        }
        row.push({ id, lo, hi });
      }
    }
    below = row;
  }
}

export const crane: SceneDef = {
  id: 'crane',
  title: 'Tower crane',
  category: 'machines',
  caption: 'A tower crane that nothing but its ballast keeps upright. Four ropes carry the magnet, and two more pull the trolley along the jib.',
  hint: 'The magnet is on, and the red line shows what is below it. Lower it onto the long stone, hoist, slew to the two piers until the line meets the cross, and let go with Space, which also switches it on again. The ball on the other side is for the chimney, and the striped iron is too heavy for the far end of the jib.',
  keys: ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', ' '],
  controls: {
    left: { x: { label: 'Slew', ends: ['left', 'right'] }, y: { label: 'Trolley', ends: ['in', 'out'] } },
    right: { y: { label: 'Hoist', ends: ['down', 'up'] } },
    action: 'Magnet on or off',
    triggers: 'right',
  },
  options: [COURSES],
  build(options) {
    const b = new SceneBuilder();
    floor(b, [0.78, 0.74, 0.66], 0.8);
    const yellow = paint(b, 'ochre', { roughness: 0.45, metalness: 0.1 });
    const dark = paint(b, 'charcoal', { roughness: 0.55, metalness: 0.4 });
    const concrete = paint(b, 'bone', { roughness: 0.9, pattern: 3 });
    const light = paint(b, 'chalk', { roughness: 0.5 });
    const glass = paint(b, 'prussian', { roughness: 0.12, metalness: 0.3 });
    const accent = paint(b, 'vermilion', { roughness: 0.4, metalness: 0.15 });
    const wire = paint(b, [0.23, 0.23, 0.25], { roughness: 0.5, metalness: 0.7 });
    const lamp = paint(b, 'vermilion', { emissive: 2.5 });
    const stone = paint(b, 'chalk', { roughness: 0.92, pattern: 3 });
    const rough = paint(b, 'slate', { roughness: 0.95, pattern: 3 });

    // ------------------------------------------------------------------------------------------------- base and mast, one body
    const feet: Part[] = [];
    for (const x of [-FOOT, FOOT]) {
      for (const z of [-FOOT, FOOT]) {
        feet.push({ shape: { type: 'box', half: [0.3, 0.09, 0.3] }, pos: [x, 0.09, z], density: 3000, material: dark });
        feet.push({ shape: { type: 'box', half: [0.52, 0.4, 0.52] }, pos: [x * 0.61, 0.8, z * 0.61], density: 2000, material: concrete });
      }
    }
    for (const turn of [-1, 1]) {
      feet.push({ shape: { type: 'box', half: [FOOT * Math.SQRT2 + 0.12, 0.11, 0.13] }, pos: [0, 0.29, 0], rot: quat.fromAxisAngle([0, 1, 0], (turn * Math.PI) / 4), density: 2500, material: dark });
    }
    const mast = b.compound([
      ...feet,
      { shape: { type: 'box', half: [MAST, (RING - 0.6) / 2, MAST] }, pos: [0, (RING + 0.2) / 2, 0], density: 160, visible: false },
    ], { at: [0, 0, 0], friction: 0.9 });
    const foot = 0.4, top = RING - 0.24, bays = 9;
    const corner = (k: number, y: number): Vec3 => [[-1, 1, 1, -1][k % 4]! * MAST, y, [-1, -1, 1, 1][k % 4]! * MAST];
    for (let k = 0; k < 4; k++) {
      bar(b, mast, corner(k, foot), corner(k, top), 0.055, yellow);
      for (let n = 0; n <= bays; n++) {
        const y = foot + ((top - foot) * n) / bays, up = foot + ((top - foot) * (n + 1)) / bays;
        if (n > 0) bar(b, mast, corner(k, y), corner(k + 1, y), 0.026, yellow);
        if (n < bays) bar(b, mast, corner(k + (n % 2), y), corner(k + 1 - (n % 2), up), 0.022, yellow);
      }
    }
    b.visual(mast, { type: 'cylinder', radius: 0.62, halfLength: 0.08 }, { pos: [0, RING - 0.16, 0], material: dark });
    b.visual(mast, { type: 'cylinder', radius: 0.5, halfLength: 0.09 }, { pos: [0, RING + 0.01, 0], material: light });

    // --------------------------------------------------------------------------------------------- everything that turns, one body
    const rot = facing(START.angle);
    const deep = 0.34, high = 0.66;
    const jib = b.compound([
      { shape: { type: 'box', half: [LONG / 2, high / 2, deep] }, pos: [LONG / 2, JIB + high / 2, 0], density: 135, visible: false },
      { shape: { type: 'box', half: [SHORT / 2, 0.07, 0.42] }, pos: [-SHORT / 2, JIB, 0], density: 700, material: dark },
      ...[0, 1, 2].map((i): Part => ({ shape: { type: 'box', half: [0.19, 0.62, 0.36] }, pos: [-SHORT + 0.24 + i * 0.41, JIB - 0.36, 0], density: 2450, material: concrete })),
      { shape: { type: 'box', half: [0.5, 0.16, 0.5] }, pos: [0, JIB - 0.3, 0], density: 900, material: dark },
      { shape: { type: 'box', half: [0.5, 0.52, 0.36] }, pos: [0.78, JIB - 0.5, 0.86], density: 220, material: light },
      { shape: { type: 'box', half: [0.1, (APEX - JIB) / 2, 0.1] }, pos: [0, (APEX + JIB) / 2, 0], density: 900, visible: false },
    ], { at: [0, 0, 0], rot, friction: 0.6 });
    // The jib: two chords below, one above, and a zigzag on every side.
    const steps = 13, first = 0.45, bay = (LONG - first) / steps;
    for (const z of [-deep, deep]) bar(b, jib, [0, JIB, z], [LONG, JIB, z], 0.045, yellow);
    bar(b, jib, [first, JIB + high, 0], [LONG - bay / 2, JIB + high, 0], 0.05, yellow);
    for (let i = 0; i <= steps; i++) {
      const x = first + i * bay, crest: Vec3 = [Math.min(x + bay / 2, LONG - bay / 2), JIB + high, 0];
      bar(b, jib, [x, JIB, -deep], [x, JIB, deep], 0.022, yellow);
      for (const z of [-deep, deep]) {
        if (i === steps) continue;
        bar(b, jib, [x, JIB, z], crest, 0.022, yellow);
        bar(b, jib, crest, [x + bay, JIB, z], 0.022, yellow);
      }
    }
    // The head, and the ties that hold both arms up.
    for (const x of [-0.42, 0.42]) for (const z of [-deep, deep]) bar(b, jib, [x, JIB - 0.15, z], [0, APEX, z * 0.25], 0.05, yellow);
    for (const [y, s] of [[JIB + 0.8, 0.66], [JIB + 1.55, 0.36]] as const) {
      for (const z of [-1, 1]) {
        bar(b, jib, [-0.42 * s, y, z * deep * (s + 0.09)], [0.42 * s, y, z * deep * (s + 0.09)], 0.024, yellow);
        bar(b, jib, [z * 0.42 * s, y, -deep * (s + 0.09)], [z * 0.42 * s, y, deep * (s + 0.09)], 0.024, yellow);
      }
    }
    b.visual(jib, { type: 'box', half: [0.13, 0.07, 0.16] }, { pos: [0, APEX, 0], material: dark });
    b.visual(jib, { type: 'sphere', radius: 0.065 }, { pos: [0, APEX + 0.13, 0], material: lamp });
    b.visual(jib, { type: 'sphere', radius: 0.055 }, { pos: [LONG + 0.05, JIB + 0.08, 0], material: lamp });
    for (const out of [4.4, 8.2]) bar(b, jib, [0, APEX, 0], [out, JIB + high, 0], 0.024, dark);
    for (const z of [-1, 1]) {
      bar(b, jib, [0, APEX, z * 0.08], [-SHORT + 0.25, JIB + 0.05, z * 0.36], 0.024, dark);
      // A rail along the counter-jib.
      bar(b, jib, [-0.5, JIB + 0.55, z * 0.4], [-SHORT, JIB + 0.55, z * 0.4], 0.016, yellow);
      for (let i = 0; i < 4; i++) bar(b, jib, [-0.8 - i * 0.99, JIB, z * 0.4], [-0.8 - i * 0.99, JIB + 0.55, z * 0.4], 0.016, yellow);
    }
    // The winch, and the windows of the cab.
    b.visual(jib, { type: 'cylinder', radius: 0.2, halfLength: 0.24 }, { pos: [-1.6, JIB + 0.29, 0], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: accent });
    for (const z of [-0.27, 0.27]) b.visual(jib, { type: 'cylinder', radius: 0.27, halfLength: 0.025 }, { pos: [-1.6, JIB + 0.29, z], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: dark });
    b.visual(jib, { type: 'box', half: [0.02, 0.3, 0.3] }, { pos: [1.27, JIB - 0.38, 0.86], material: glass });
    b.visual(jib, { type: 'box', half: [0.32, 0.24, 0.02] }, { pos: [0.9, JIB - 0.32, 1.21], material: glass });
    b.visual(jib, { type: 'box', half: [0.55, 0.03, 0.41] }, { pos: [0.8, JIB + 0.05, 0.86], material: dark });

    const slewing = b.hinge(mast, jib, [0, RING, 0], [0, 1, 0], { motor: { speed: 0, maxTorque: TORQUE } });
    const aloft = (x: number, y: number, z: number): Vec3 => quat.rotate(rot, [x, y, z]);

    // ---------------------------------------------------------------------------------------------------- trolley, falls, magnet
    const trolley = b.box([0.6, 0.07, 0.48], { at: aloft(START.out, JIB - 0.16, 0), rot, mass: 160, material: accent });
    for (const x of [-0.36, 0.36]) {
      for (const z of [-deep, deep]) b.visual(trolley, { type: 'cylinder', radius: 0.1, halfLength: 0.035 }, { pos: [x, 0.13, z * 1.18], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: dark });
    }
    b.slider(jib, trolley, aloft(START.out, JIB - 0.16, 0), aloft(1, 0, 0), { limit: [TRAVEL[0] - START.out - 0.02, TRAVEL[1] - START.out + 0.02] });
    const thin = { radius: 0.012, material: wire };
    const haul = (from: number, side: number): number => b.rope(jib, aloft(from, JIB - 0.14, 0), trolley, aloft(START.out + side * 0.6, JIB - 0.14, 0), thin);
    const inward = haul(0.5, -1), outward = haul(LONG - 0.05, 1);

    const start = 3;
    const face = TROLLEY - start - MAGNET;
    // An octagon of two boxes, drawn as a disc, under a block with the four sheaves. Its middle is the middle of the falls.
    const disc = 0.56, eighth = quat.fromAxisAngle([0, 1, 0], Math.PI / 4);
    const magnet = b.compound([
      { shape: { type: 'box', half: [disc * 0.8, 0.1, disc * 0.4] }, pos: [0, 0.1, 0], visible: false },
      { shape: { type: 'box', half: [disc * 0.4, 0.1, disc * 0.8] }, pos: [0, 0.1, 0], visible: false },
      { shape: { type: 'box', half: [disc * 0.58, 0.099, disc * 0.58] }, pos: [0, 0.1, 0], rot: eighth, visible: false },
      ...[-1, 1].map((x): Part => ({ shape: { type: 'box', half: [0.05, 0.06, SPREAD[1] + 0.05] }, pos: [x * SPREAD[0], 0.55, 0], material: accent })),
      { shape: { type: 'box', half: [SPREAD[0] - 0.05, 0.07, 0.08] }, pos: [0, 0.54, 0], material: accent },
    ], { at: aloft(START.out, face, 0), rot, mass: 320, friction: 0.6 });
    b.visual(magnet, { type: 'cylinder', radius: disc, halfLength: 0.075 }, { pos: [0, 0.075, 0], material: dark });
    b.visual(magnet, { type: 'cylinder', radius: disc * 0.8, halfLength: 0.045 }, { pos: [0, 0.19, 0], material: accent });
    b.visual(magnet, { type: 'cylinder', radius: 0.13, halfLength: 0.12 }, { pos: [0, 0.32, 0], material: dark });
    for (const x of [-1, 1]) for (const z of [-1, 1]) bar(b, magnet, [x * SPREAD[0], 0.52, z * SPREAD[1]], [x * 0.27, 0.2, z * 0.27], 0.02, dark);
    // A plumb line of light shows what is right below. The ground hides the rest of it.
    b.visual(magnet, { type: 'cylinder', radius: 0.009, halfLength: 3.6 }, { pos: [0, -3.6, 0], material: lamp });
    const falls = [-1, 1].flatMap((x) => [-1, 1].map((z) =>
      b.rope(trolley, aloft(START.out + x * SPREAD[0], TROLLEY, z * SPREAD[1]), magnet, aloft(START.out + x * SPREAD[0], face + MAGNET, z * SPREAD[1]), { ...thin, radius: 0.014 })));
    const grip: GripSpec = {
      at: b.anchorFor(magnet, aloft(START.out, face, 0)), direction: v3.sub(b.anchorFor(magnet, aloft(START.out, face - 1, 0)), b.anchorFor(magnet, aloft(START.out, face, 0))),
      reach: 0.03, strength: PULL,
    };

    // ------------------------------------------------------------------------------------------------------------------ the driver
    const dt = DEFAULT_PARAMS.dt;
    const hold = b.memory<Hold>({ body: -1, joint: -1 });
    const [sx, , sz] = spot(START.angle, START.out, 0);
    // `low` is the length at which hoisting began. `load` is where the load hangs over the ground by the driver's reckoning, and how fast it goes: a pendulum under the trolley.
    const crab = b.memory({ on: true, held: false, wait: false, slew: 0, run: 0, hoist: 0, angle: START.angle, out: START.out, length: start, low: start, load: [sx, sz, 0, 0] });
    /** The next speed: towards the target at a limited rate, and never faster than it can stop within the room that is left. */
    const ramp = (speed: number, target: number, rate: number, back = Infinity, ahead = Infinity): number =>
      clamp(speed + clamp(target - speed, -rate * dt, rate * dt), -Math.sqrt(2 * rate * Math.max(0, back)), Math.sqrt(2 * rate * Math.max(0, ahead)));
    const press = onAction((rt) => {
      crab.on = !crab.on;
      if (!crab.on) rt.release?.(hold);
    });
    b.script((rt) => {
      press(rt);
      if (crab.on) rt.grip?.(hold, magnet, grip);
      const { x, y } = rt.input, lift = rt.input.right?.y ?? 0;
      // The hoist stops by itself when the magnet has caught something, until the stick is let go.
      const caught = hold.body >= 0;
      if (caught && !crab.held) {
        crab.wait = true;
        crab.hoist = 0;
      }
      if (lift >= 0) crab.wait = false;
      crab.held = caught;

      const { load, angle, out } = crab;
      const away = [Math.sin(angle), -Math.cos(angle)] as const, along = [Math.cos(angle), Math.sin(angle)] as const;
      const dx = load[0]! - out * away[0], dz = load[1]! - out * away[1], pull = -DEFAULT_PARAMS.gravity[1] / crab.length;
      load[2] = (load[2]! - pull * dx * dt) / (1 + DRAG * dt);
      load[3] = (load[3]! - pull * dz * dt) / (1 + DRAG * dt);
      load[0]! += load[2] * dt;
      load[1]! += load[3] * dt;

      crab.slew = ramp(crab.slew, SLEW.top * x, SLEW.ramp);
      crab.run = ramp(crab.run, RUN.top * y, RUN.ramp, out - TRAVEL[0], TRAVEL[1] - out);
      if (crab.hoist > 0 || crab.wait) crab.low = crab.length;
      const top = caught && lift > 0 && crab.length > crab.low - TAKE.way ? TAKE.speed : HOIST.top;
      crab.hoist = ramp(crab.hoist, crab.wait ? 0 : -top * lift, HOIST.ramp, crab.length - FALLS[0], FALLS[1] - crab.length);
      // Going round, a load hangs outwards by itself: that is not swinging.
      const steady = (out * crab.slew ** 2) / (pull - crab.slew ** 2);
      const swing = [CATCH * (dx * away[0] + dz * away[1] - steady), (CATCH * (dx * along[0] + dz * along[1])) / out].map((s) => (Math.abs(s) < 2e-4 ? 0 : s));
      const run = clamp(crab.run + swing[0]!, (TRAVEL[0] - out) / dt, (TRAVEL[1] - out) / dt), slew = crab.slew + swing[1]!;
      crab.angle += slew * dt;
      crab.out += run * dt;
      crab.length += crab.hoist * dt;

      rt.setMotorSpeed(slewing, -slew);
      rt.setReelSpeed?.(inward, run);
      rt.setReelSpeed?.(outward, -run);
      for (const fall of falls) rt.setReelSpeed?.(fall, crab.hoist);
    });

    // --------------------------------------------------------------------------------------------------------------------- the yard
    const block = (angle: number, out: number, half: Vec3, density: number, material: number, y = 0): number =>
      b.box(half, { at: spot(angle, out, y + half[1]), rot: facing(angle), density, friction: 0.8, material });

    // Two piers, and what belongs on top of them, turned so that slewing brings it round the right way.
    const plinth = 0.16;
    const foundation = b.box([0.75, plinth / 2, 1.45], { at: spot(PORTAL.angle, PORTAL.out, plinth / 2), rot: facing(PORTAL.angle), motion: 'static', friction: 0.8, material: rough });
    for (const half of [[0.2, 0.004, 0.02], [0.02, 0.004, 0.2]] as const) b.visual(foundation, { type: 'box', half: [...half] }, { pos: [0, plinth / 2, 0], material: accent });
    for (const side of [-1, 1]) {
      for (const [n, wide] of [[0, 0.3], [1, 0.27]] as const) {
        b.box([wide, 0.45, wide], {
          at: v3.add(spot(PORTAL.angle, PORTAL.out, plinth + 0.45 + n * 0.9), v3.scale([Math.cos(PORTAL.angle), 0, Math.sin(PORTAL.angle)], side * 0.85)),
          rot: facing(PORTAL.angle), density: 2300, friction: 0.8, material: stone,
        });
      }
    }
    block(START.angle, START.out, [0.33, 0.2, 1.25], 2300, stone);
    block(1.3, 4.6, [0.3, 0.17, 0.62], 2300, stone);
    block(1.42, 7.4, [0.45, 0.34, 0.5], 2300, rough);
    // A steel girder.
    const girder = paint(b, 'teal', { roughness: 0.45, metalness: 0.3 });
    b.compound([-1, 1].map((s): Part => ({ shape: { type: 'box', half: [0.24, 0.03, 1.15] }, pos: [0, 0.27 + s * 0.24, 0] })).concat({ shape: { type: 'box', half: [0.03, 0.21, 1.15] }, pos: [0, 0.27, 0] }), {
      at: spot(0.6, 8.2, 0), rot: facing(0.6), density: 7800, friction: 0.6, material: girder,
    });
    // Five tonnes of iron: too much for the far end of the jib.
    const iron = paint(b, 'charcoal', { roughness: 0.5, metalness: 0.8 });
    const heavy = block(1.95, 4.4, [0.5, 0.26, 0.64], 7800, iron);
    for (const z of [-0.4, 0.4]) b.visual(heavy, { type: 'box', half: [0.504, 0.264, 0.06] }, { pos: [0, 0, z], material: yellow });

    // The ball has a flat top for the magnet, and lies in a ring of timber.
    const { radius } = BALL;
    const ball = b.compound([
      { shape: { type: 'sphere', radius } },
      { shape: { type: 'box', half: [0.24, 0.06, 0.24] }, pos: [0, radius, 0] },
    ], { at: spot(BALL.angle, BALL.out, radius), rot: facing(BALL.angle), mass: BALL.mass, friction: 0.6, material: iron });
    b.visual(ball, { type: 'torus', radius: radius * 0.985, tube: 0.03 }, { material: accent });

    chimney(b, read(options, COURSES), ([[0.66, 0.36, 0.23], [0.62, 0.31, 0.2], [0.69, 0.4, 0.27], [0.55, 0.27, 0.19]] as const).map((c) => paint(b, [...c], { roughness: 0.88, pattern: 2 })), concrete);

    b.params({ substeps: 2, linearDamping: DRAG, angularDamping: 0.3 });
    b.camera({ target: [0.2, 4.7, -1.6], distance: 23, yaw: 0.32, pitch: 0.22 });
    return b.build();
  },
};
