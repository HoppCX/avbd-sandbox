// The stages of the chain reaction, in the order in which they set each other off. Every stage is a function that builds its
// part of the machine and returns the bodies the camera watches. Nothing is scripted: what one stage hands to the next is a ball
// that arrives, a slab that falls or a latch that gives way.
//
// Seen from the front, x runs to the right and y up. The way there leads through the front lane from left to right, the stone
// flies home through the back lane.
import type { Part, SceneBuilder } from '../builder.ts';
import type { Quat, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { PIGMENT, paint, paints } from './common.ts';

/** Heights of the plinth and of the domino deck, and the two lanes in z. */
export const PLINTH = 0.3;
const DECK = 3.2;
export const FRONT = 0.5;
const BACK = -1.35;

const UP: Vec3 = [0, 1, 0];
/** Turns the axis of capsules and cylinders from Y to Z. */
const ALONG_Z: Quat = quat.fromAxisAngle([1, 0, 0], Math.PI / 2);
const aboutZ = (angle: number): Quat => quat.fromAxisAngle([0, 0, 1], angle);

/** Fixed parts share a few quiet materials. What moves is painted in the order of its turn, from blue through green and yellow to red. */
export function palette(b: SceneBuilder) {
  return {
    plinth: paint(b, [0.8, 0.71, 0.56], { roughness: 0.85, pattern: 1 }),
    timber: paint(b, [0.6, 0.45, 0.31], { roughness: 0.8, pattern: 1 }),
    dark: paint(b, 'umber', { roughness: 0.8, pattern: 1 }),
    brass: paint(b, [0.8, 0.63, 0.33], { roughness: 0.3, metalness: 0.85 }),
    iron: paint(b, 'slate', { roughness: 0.35, metalness: 0.7 }),
    marble: paint(b, 'chalk', { roughness: 0.2, pattern: 5 }),
    crank: paint(b, 'prussian', { roughness: 0.45 }),
    lift: paint(b, 'sage', { roughness: 0.45 }),
    sheet: paint(b, 'ochre', { roughness: 0.6, pattern: 5 }),
    wheel: paint(b, 'vermilion', { roughness: 0.4 }),
    jelly: paint(b, 'rose', { roughness: 0.25 }),
    latch: paint(b, 'plum', { roughness: 0.45 }),
  };
}
export type Palette = ReturnType<typeof palette>;

// ---------------------------------------------------------------------------------------------------------------- building blocks

/** A round bar between two points. */
const bar = (from: Vec3, to: Vec3, radius: number): Part => ({
  shape: { type: 'capsule', radius, halfLength: v3.distance(from, to) / 2 },
  pos: v3.lerp(from, to, 0.5),
  rot: quat.fromTo(UP, v3.sub(to, from)),
});
const wire = (points: readonly Vec3[], radius: number): Part[] => points.slice(1).map((p, i) => bar(points[i]!, p, radius));
const plank = (pos: Vec3, half: Vec3, rot?: Quat): Part => ({ shape: { type: 'box', half }, pos, ...(rot && { rot }) });

/** Crossed boxes that make a wheel about Z with sixteen flats. */
const drum = (radius: number, half: number): Part[] =>
  Array.from({ length: 8 }, (_, i) => ({ ...plank([0, 0, 0], [radius, radius * Math.tan(Math.PI / 16), half], aboutZ((i * Math.PI) / 8)), visible: false }));

const WIRE = 0.018;

interface TrackPoint {
  /** Where the centre of the ball passes. */
  at: Vec3;
  /** Leans the track towards its right hand side, radians. */
  bank?: number;
}

/** Two wires on which a ball of the given radius rolls, and a third one on the outside of a curve to the left. */
function track(points: readonly TrackPoint[], ball: number, guard = false): Part[] {
  const gauge = 1.25 * ball;
  const reach = ball + WIRE;
  const drop = Math.sqrt(reach * reach - (gauge * gauge) / 4);
  const line = (aside: number, above: number): Vec3[] =>
    points.map(({ at, bank = 0 }, i) => {
      const along = v3.normalize(v3.sub(points[Math.min(i + 1, points.length - 1)]!.at, points[Math.max(i - 1, 0)]!.at));
      const right = v3.normalize(v3.cross(along, UP));
      const up = v3.cross(right, along);
      const c = Math.cos(bank), s = Math.sin(bank);
      return v3.addScaled(v3.addScaled(at, right, aside * c - above * s), up, aside * s + above * c);
    });
  const lines = [line(-gauge / 2, -drop), line(gauge / 2, -drop)];
  if (guard) lines.push(line(reach, 0.2 * ball));
  return lines.flatMap((l) => wire(l, WIRE));
}

// ---------------------------------------------------------------------------------------------------------------------- 1. marble

const MARBLE = 0.09;
const COIL = { x: -6, radius: 0.65, turns: 2, drop: 0.45, bottom: DECK + 1.15 };

/** A marble on a coil of wire. It waits in a slight hollow at the top until it is pushed. */
export function marbleRun(b: SceneBuilder, p: Palette): { marble: number } {
  const { x, radius, turns, drop, bottom } = COIL;
  const top = bottom + turns * drop;
  const centre: Vec3 = [x, 0, FRONT - radius];
  const path: TrackPoint[] = [{ at: [x - 1, top + 0.03, FRONT] }, { at: [x - 0.5, top + 0.036, FRONT] }];
  const steps = 36 * turns;
  for (let i = 0; i <= steps; i++) {
    const turn = (i / steps) * turns;
    const angle = 2 * Math.PI * turn;
    path.push({
      at: [centre[0] + radius * Math.sin(angle), top - drop * turn, centre[2] + radius * Math.cos(angle)],
      bank: 0.5 * Math.min(1, 4 * turn, 4 * (turns - turn)),
    });
  }
  path.push({ at: [x + 0.95, bottom - 0.03, FRONT] });
  const coil = b.compound(track(path, MARBLE, true), { at: [0, 0, 0], motion: 'static', friction: 0.5, material: p.brass });
  // The end stop behind the marble.
  b.box([0.02, 0.12, 0.1], { at: [x - 1 - MARBLE - 0.021, top, FRONT], motion: 'static', material: p.timber });
  for (const angle of [0.5, 1, 1.5]) {
    const out: Vec3 = [Math.sin(angle * Math.PI), 0, Math.cos(angle * Math.PI)];
    const foot = v3.addScaled(centre, out, radius + 0.2);
    b.capsule(0.03, (top - PLINTH) / 2, { at: [foot[0], (top + PLINTH) / 2, foot[2]], motion: 'static', material: p.timber });
    for (let turn = 0; turn < turns; turn++) {
      const y = top - drop * (turn + angle / 2);
      b.visual(coil, { type: 'capsule', radius: 0.012, halfLength: 0.06 }, { pos: v3.add(v3.addScaled(centre, out, radius + 0.15), [0, y, 0]), rot: quat.fromTo(UP, out), material: p.brass });
    }
  }
  const marble = b.sphere(MARBLE, { at: [x - 1 + 0.002, top + 0.0302, FRONT], friction: 0.5, material: p.marble });
  return { marble };
}

// ----------------------------------------------------------------------------------------------------------- 2. crank and dominoes

const CRANK: Vec3 = [-4.6, DECK + 0.66, FRONT];

/** The marble drops into the cup of a bell crank, whose hammer swings against the first domino. */
export function bellCrank(b: SceneBuilder, p: Palette): { crank: number } {
  const [x, y, z] = CRANK;
  const cup = -0.32;
  const crank = b.compound([
    plank([cup, -0.015, 0], [0.15, 0.015, 0.14]),
    plank([cup - 0.14, 0.05, 0], [0.01, 0.05, 0.14]),
    plank([cup + 0.14, 0.05, 0], [0.01, 0.05, 0.14]),
    plank([cup, 0.05, -0.13], [0.15, 0.05, 0.01]),
    plank([cup, 0.05, 0.13], [0.15, 0.05, 0.01]),
    plank([0, -0.015, 0], [0.18, 0.015, 0.03]),
    plank([0, -0.26, 0], [0.018, 0.26, 0.03]),
    { ...bar([0, -0.52, -0.05], [0, -0.52, 0.05], 0.05), density: 1500 },
    { shape: { type: 'sphere', radius: 0.07 }, pos: [0.19, -0.015, 0], density: 3200 },
  ], { at: CRANK, density: 300, material: p.crank });
  b.hinge(b.anchorBody(), crank, CRANK, [0, 0, 1], { limit: [0, 0.75] });
  // Stops the marble over the cup.
  b.box([0.02, 0.22, 0.14], { at: [x + cup + MARBLE + 0.03, COIL.bottom + 0.05, z], motion: 'static', friction: 0.1, material: p.timber });
  for (const side of [-1, 1]) {
    b.box([0.03, 0.42, 0.015], { at: [x, DECK + 0.42, z + side * 0.2], motion: 'static', material: p.timber });
    b.box([0.02, 0.24, 0.015], { at: [x + 0.03 + cup / 2, y + 0.4, z + side * 0.17], rot: aboutZ(0.6), motion: 'static', material: p.timber });
  }
  b.visual(crank, { type: 'cylinder', radius: 0.025, halfLength: 0.23 }, { rot: ALONG_Z, material: p.brass });
  return { crank };
}

const DOMINOES = { count: 14, first: 0.22, growth: 1.135, x: CRANK[0] + 0.17 };
const DECK_END = -0.3;

/** Each slab is an eighth larger than the one before, so that the last weighs a hundred and forty times as much as the first. */
export function dominoes(b: SceneBuilder, p: Palette): void {
  const left = CRANK[0] - 0.2;
  b.box([(DECK_END - left) / 2, 0.05, 0.42], { at: [(DECK_END + left) / 2, DECK - 0.05, FRONT], motion: 'static', friction: 0.8, material: p.timber });
  for (const x of [left + 0.15, -2.6, DECK_END - 0.15]) {
    for (const side of [-1, 1]) {
      b.box([0.05, (DECK - 0.1 - PLINTH) / 2, 0.05], { at: [x, (DECK - 0.1 + PLINTH) / 2, FRONT + side * 0.32], motion: 'static', material: p.dark });
    }
  }
  const { count, first, growth } = DOMINOES;
  const sweep = [PIGMENT.cerulean, PIGMENT.teal, PIGMENT.verdigris, PIGMENT.sage];
  let { x } = DOMINOES;
  for (let i = 0; i < count; i++) {
    const tall = first * growth ** i;
    const t = (i / (count - 1)) * (sweep.length - 1.001);
    const k = Math.floor(t);
    b.box([0.065 * tall, tall / 2, 0.25 * tall], {
      at: [x, DECK + tall / 2, FRONT], density: 700, friction: 0.6, material: paint(b, v3.lerp([...sweep[k]!], [...sweep[k + 1]!], t - k), { roughness: 0.4 }),
    });
    x += 0.44 * tall;
  }
}

// ------------------------------------------------------------------------------------------------------------------------- 3. lift

const LIFT = { bucket: 0.1, wheel: 0.45, axle: 5.3, travel: 2.15, rim: DECK - 0.1, platform: 1.25 };
const PASSENGER = 0.12;

/** The last slab rolls an iron ball into a bucket. It goes down and, over a wheel, pulls up a platform with a ball a fortieth as heavy. */
export function lift(b: SceneBuilder, p: Palette): { iron: number; passenger: number } {
  const { bucket: x, wheel: radius, axle, travel, rim, platform: floor } = LIFT;
  const world = b.anchorBody();
  const r = 0.2;
  // It lies in a slight hollow of its rails, as high as the slab strikes hardest.
  const seat = DECK_END - 0.74, y = DECK + 0.5;
  const rails = track([{ at: [seat - 0.1, y + 0.02, FRONT] }, { at: [seat, y, FRONT] }, { at: [seat + 0.1, y + 0.008, FRONT] }, { at: [DECK_END - 0.05, y - 0.03, FRONT] }], r);
  b.compound(rails, { at: [0, 0, 0], motion: 'static', friction: 0.5, material: p.brass });
  for (const px of [seat + 0.08, DECK_END - 0.12]) {
    for (const side of [-1, 1]) b.capsule(0.018, 0.13, { at: [px, DECK + 0.15, FRONT + side * 0.125], motion: 'static', material: p.brass });
  }
  const iron = b.sphere(r, { at: [seat, y + 0.0005, FRONT], mass: 120, friction: 0, material: p.iron });

  const depth = 0.4, half = 0.29, wall = 0.02, bail = 0.98;
  const bucket = b.compound([
    plank([0, -depth, 0], [half, wall, half]),
    ...[-1, 1].flatMap((side) => [
      plank([side * (half - wall), -depth / 2, 0], [wall, depth / 2, half]),
      plank([0, -depth / 2, side * (half - wall)], [half, depth / 2, wall]),
      bar([0, 0, side * half], [0, bail, side * half], 0.018),
    ]),
    bar([0, bail, -half], [0, bail, half], 0.025),
  ], { at: [x, rim, FRONT], mass: 7, friction: 0.5, material: p.lift });
  b.slider(world, bucket, [x, rim, FRONT], UP, { limit: [-travel, 0] });

  const right = x + 2 * radius;
  const tilt = -0.14, trough = 0.2;
  const yoke = 0.75;
  const platform = b.compound([
    // A trough, so that the ball leaves in the middle.
    ...[-1, 1].map((side) => plank([0, 0.12 * Math.sin(trough), side * 0.12], [0.24, 0.02, 0.12], quat.mul(aboutZ(tilt), quat.fromAxisAngle([1, 0, 0], -side * trough)))),
    plank([-0.22, 0.12, 0], [0.015, 0.1, 0.24]),
    ...[-1, 1].flatMap((side) => [
      plank([0, 0.06, side * 0.23], [0.22, 0.05, 0.012]),
      bar([0, 0, side * 0.26], [0, yoke, side * 0.26], 0.018),
    ]),
    bar([0, yoke, -0.26], [0, yoke, 0.26], 0.025),
  ], { at: [right, floor, FRONT], mass: 9, friction: 0.4, material: p.lift });
  b.slider(world, platform, [right, floor, FRONT], UP);
  const shaft = floor + travel - 0.07;
  b.box([0.02, (shaft - PLINTH) / 2, 0.26], { at: [right + 0.27, (shaft + PLINTH) / 2, FRONT], motion: 'static', friction: 0, material: p.dark });
  const passenger = b.sphere(PASSENGER, { at: [right + 0.25 - PASSENGER - 0.002, floor + 0.02 + PASSENGER + 0.003, FRONT], mass: 3, friction: 0.5, material: p.marble });

  const hub: Vec3 = [x + radius, axle, FRONT];
  const wheel = b.compound(drum(radius - 0.031, 0.05), { at: hub, mass: 8, friction: 0.9 });
  b.hinge(world, wheel, hub, [0, 0, 1]);
  for (const side of [-1, 1]) {
    b.visual(wheel, { type: 'torus', radius: radius + 0.01, tube: 0.022 }, { pos: [0, 0, side * 0.06], rot: ALONG_Z, material: p.lift });
    b.box([0.04, (axle - PLINTH) / 2 + 0.03, 0.03], { at: [hub[0], (axle + PLINTH) / 2, FRONT + side * 0.36], motion: 'static', material: p.dark });
  }
  b.visual(wheel, { type: 'cylinder', radius: radius - 0.02, halfLength: 0.035 }, { rot: ALONG_Z, material: p.lift });
  for (let i = 0; i < 3; i++) b.visual(wheel, { type: 'box', half: [radius - 0.05, 0.025, 0.045] }, { rot: aboutZ((i * Math.PI) / 3), material: p.brass });
  b.visual(world, { type: 'cylinder', radius: 0.03, halfLength: 0.4 }, { pos: hub, rot: ALONG_Z, material: p.brass });

  const line: Vec3[] = [];
  const link = 0.13;
  const climb = (px: number, from: number, to: number): Vec3[] => {
    const n = Math.round(Math.abs(to - from) / link);
    return Array.from({ length: n }, (_, i) => [px, from + ((to - from) * i) / n, FRONT]);
  };
  line.push(...climb(x, rim + bail, axle));
  const arc = Math.round((Math.PI * radius) / link);
  for (let i = 0; i < arc; i++) line.push([hub[0] - radius * Math.cos((i * Math.PI) / arc), axle + radius * Math.sin((i * Math.PI) / arc), FRONT]);
  line.push(...climb(right, axle, floor + yoke), [right, floor + yoke, FRONT]);
  b.chain(line, { radius: 0.016, linkMass: 0.15, friction: 0.9, material: p.brass, from: bucket, to: platform, family: b.newFamily() });

  // A coil under the bucket lets it down gently.
  b.spring(world, [x, PLINTH, FRONT], bucket, [x, rim - depth, FRONT], { stiffness: 120, damping: 1000, radius: 0.016, material: p.lift });
  return { iron, passenger };
}

// ------------------------------------------------------------------------------------------------------ 4. trampoline and big wheel

const SHEET = { x: 2.5, y: 2, half: 0.55, tilt: 0.19, grid: 13 };
const WHEEL = { x: 4.9, y: 2.55, radius: 1.12, speed: 0.6, paddles: 8 };

/** A board stops the ball over the middle of a tilted sheet, which throws it into the tray beside the big wheel. */
export function trampoline(b: SceneBuilder, p: Palette): void {
  const { x, y, half, tilt, grid } = SHEET;
  const from = LIFT.bucket + 2 * LIFT.wheel + 0.3, top = LIFT.platform + LIFT.travel;
  const stop = x + PASSENGER + 0.002, end = x - 0.2;
  b.compound(track([{ at: [from, top + 0.07, FRONT] }, { at: [end, top - 0.01, FRONT] }], PASSENGER), { at: [0, 0, 0], motion: 'static', friction: 0.5, material: p.brass });
  b.box([0.02, 0.34, 0.13], { at: [stop + 0.02, top - 0.06, FRONT], motion: 'static', friction: 0, material: p.timber });
  const posts: Part[] = [];
  for (const side of [-1, 1]) {
    const z = FRONT + side * 0.16, px = x - half - 0.1;
    posts.push(bar([px, PLINTH, z], [px, top + 0.25, z], WIRE), bar([px, top + 0.25, z], [stop + 0.02, top + 0.25, z], WIRE), bar([px, top - 0.12, z], [px, top - 0.12, FRONT + side * 0.075], WIRE));
  }
  b.compound(posts, { at: [0, 0, 0], motion: 'static', material: p.brass });

  const across: Vec3 = [Math.cos(tilt), -Math.sin(tilt), 0];
  const step = (2 * half) / (grid - 1);
  const centre: Vec3 = [x, y, FRONT];
  b.cloth({
    origin: v3.add(v3.addScaled(centre, across, -half), [0, 0, -half]),
    u: v3.scale(across, step),
    v: [0, 0, step],
    nx: grid, ny: grid,
    mass: 0.5, radius: 0.5 * step, stretch: 2200, shear: 700, bend: 0, damping: 1.5,
    material: p.sheet, friction: 0.4,
    pin: (i, j) => i === 0 || j === 0 || i === grid - 1 || j === grid - 1,
  });
  const corner = (u: number, w: number): Vec3 => v3.add(v3.addScaled(centre, across, u * half), [0, 0, w * half]);
  const world = b.anchorBody();
  for (const [u, w, s, t] of [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]] as const) {
    const side = bar(corner(u, w), corner(s, t), 0.035);
    b.visual(world, side.shape, { pos: side.pos!, rot: side.rot!, material: p.wheel });
    const [cx, cy, cz] = corner(u, w);
    b.capsule(0.03, (cy - PLINTH) / 2, { at: [cx, (cy + PLINTH) / 2, cz], motion: 'static', material: p.timber });
  }
}

/** A motor turns the wheel all the time. Its paddles take the ball from the tray, carry it over the top and let it roll out on the far side. */
export function bigWheel(b: SceneBuilder, p: Palette): void {
  const { x, y, radius, speed, paddles } = WHEEL;
  const world = b.anchorBody();
  const end = x - radius - 0.03, begin = end - 0.68;
  const tray = y + 0.02;
  b.compound([
    plank([(begin + end) / 2, tray, FRONT], [(end - begin) / 2, 0.02, 0.24], aboutZ(-0.1)),
    plank([begin - 0.01, tray + 0.06, FRONT], [0.015, 0.06, 0.24]),
    ...[-1, 1].map((side) => plank([(begin + end) / 2, tray + 0.14, FRONT + side * 0.25], [(end - begin) / 2, 0.16, 0.012])),
  ], { at: [0, 0, 0], motion: 'static', friction: 0.4, material: p.timber });
  // A backboard, for a throw that is a little too long.
  b.compound([-0.16, 0, 0.16].map((dz) => bar([end - 0.03, tray + 0.42, FRONT + dz], [end - 0.12, tray + 1.1, FRONT + dz], WIRE)).concat(
    [0.42, 0.76, 1.1].map((dy) => bar([end - 0.03 - (0.09 * (dy - 0.42)) / 0.68, tray + dy, FRONT - 0.2], [end - 0.03 - (0.09 * (dy - 0.42)) / 0.68, tray + dy, FRONT + 0.2], WIRE)),
    [-1, 1].map((side) => bar([end - 0.03, tray + 0.42, FRONT + side * 0.2], [end - 0.12, tray + 0.1, FRONT + side * 0.25], WIRE)),
  ), { at: [0, 0, 0], motion: 'static', friction: 0.1, material: p.brass });
  b.capsule(0.03, (tray - PLINTH) / 2, { at: [begin + 0.2, (tray + PLINTH) / 2 - 0.03, FRONT], motion: 'static', material: p.timber });

  // The paddles lean backwards: towards the hub while they rise, and away from it as soon as they are over the top.
  const hub = 0.3, rake = 0.7;
  const parts = drum(hub, 0.13);
  const reach = Math.sqrt(radius * radius - (hub * Math.sin(rake)) ** 2) - hub * Math.cos(rake);
  const onPaddle = (i: number, s: number, z: number): Vec3 => {
    const root = (2 * Math.PI * i) / paddles, lean = root - rake;
    return [hub * Math.cos(root) + s * reach * Math.cos(lean), hub * Math.sin(root) + s * reach * Math.sin(lean), z];
  };
  for (let i = 0; i < paddles; i++) {
    parts.push(plank(onPaddle(i, 0.5, 0), [reach / 2, 0.014, 0.17], aboutZ((2 * Math.PI * i) / paddles - rake)));
    // Wires between the paddles keep the ball from falling out in front or behind.
    for (const z of [-0.17, 0.17]) for (const s of [0.4, 0.85]) parts.push(bar(onPaddle(i, s, z), onPaddle(i + 1, s, z), 0.012));
  }
  const wheel = b.compound(parts, { at: [x, y, FRONT], mass: 25, friction: 0, material: p.wheel });
  for (const z of [-0.17, 0.17]) b.visual(wheel, { type: 'torus', radius, tube: 0.022 }, { pos: [0, 0, z], rot: ALONG_Z, material: p.brass });
  b.visual(wheel, { type: 'cylinder', radius: hub, halfLength: 0.13 }, { rot: ALONG_Z, material: p.wheel });
  b.hinge(world, wheel, [x, y, FRONT], [0, 0, 1], { motor: { speed: -speed, maxTorque: 400 } });
  for (const side of [-1, 1]) b.box([0.05, (y - PLINTH) / 2 + 0.05, 0.03], { at: [x, (y + PLINTH) / 2, FRONT + side * 0.3], motion: 'static', material: p.dark });
  b.visual(world, { type: 'cylinder', radius: 0.035, halfLength: 0.36 }, { pos: [x, y, FRONT], rot: ALONG_Z, material: p.brass });
}

// --------------------------------------------------------------------------------------------------------------- 5. jelly and latch

const GATE: Vec3 = [6.68, 1.95, FRONT];
const JELLY = 0.26;

/** The ball falls into the cup of a lever. The other end lifts a finger that has kept a jelly from sliding down its slope. */
export function jellyGate(b: SceneBuilder, p: Palette): { gate: number } {
  const [x, y, z] = GATE;
  const cup = -0.36, reach = 0.74;
  const gate = b.compound([
    plank([cup, -0.02, 0], [0.2, 0.015, 0.2]),
    plank([cup - 0.19, 0.04, 0], [0.01, 0.05, 0.2]),
    plank([cup + 0.19, 0.1, 0], [0.01, 0.12, 0.2]),
    ...[-1, 1].map((side) => plank([cup, 0.08, side * 0.2], [0.2, 0.1, 0.01])),
    { ...plank([reach / 2, 0, 0], [reach / 2, 0.02, 0.03]), density: 300 },
    { ...plank([reach, -0.14, 0], [0.02, 0.16, 0.12]), density: 550 },
  ], { at: GATE, density: 250, friction: 0.2, material: p.latch });
  b.hinge(b.anchorBody(), gate, GATE, [0, 0, 1], { limit: [0, 0.6] });
  b.visual(gate, { type: 'cylinder', radius: 0.025, halfLength: 0.27 }, { rot: ALONG_Z, material: p.brass });
  for (const side of [-1, 1]) b.box([0.03, (y - PLINTH) / 2 + 0.04, 0.02], { at: [x, (y + PLINTH) / 2, z + side * 0.27], motion: 'static', material: p.timber });

  // The jelly touches the finger and leans on it a little.
  const slope = -0.2;
  const at: Vec3 = [x + reach - 0.02 - JELLY - 0.004, y - 0.05 - JELLY, z];
  const under = v3.addScaled(at, [-Math.sin(slope), -Math.cos(slope), 0], JELLY + 0.037);
  const along: Vec3 = [Math.cos(slope), Math.sin(slope), 0];
  b.compound([
    plank(v3.addScaled(under, along, -0.06), [0.32, 0.02, 0.3], aboutZ(slope)),
    ...[-1, 1].map((side) => bar(v3.add(v3.addScaled(under, along, -0.36), [0, 0.08, side * 0.3]), v3.add(v3.addScaled(under, along, 0.24), [0, 0.08, side * 0.3]), WIRE)),
  ], { at: [0, 0, 0], motion: 'static', friction: 0, material: p.timber });
  for (const side of [-1, 1]) b.capsule(0.03, (under[1] - PLINTH) / 2, { at: [under[0] - 0.28, (under[1] + PLINTH) / 2, z + side * 0.25], motion: 'static', material: p.timber });
  b.softBlob({ center: at, sphere: JELLY - 0.03, cells: 3, density: 150, mu: 9000, lambda: 30000, damping: 0.02, material: p.jelly, friction: 0.7, radius: 0.03 });
  return { gate };
}

// --------------------------------------------------------------------------------------------------------------------- 6. trebuchet

const SHAFT: Vec3 = [7.42, 0.98, FRONT];
const TREBUCHET = { pivot: 2.45, long: 2.95, short: 0.95, hang: 0.5, weight: 390, beam: 37, stone: 21, release: 1050 };

/**
 * The jelly lands on a tread. It turns a shaft that runs to the back lane, where a hook has held down the arm of a trebuchet. The
 * pull of the arm goes through the axis of the shaft, so however heavy the counterweight is, a light push frees it.
 */
export function trebuchet(b: SceneBuilder, p: Palette): { hook: number; stone: number } {
  const world = b.anchorBody();
  const { pivot, long, short, hang, weight: heavy, beam: timber, stone: load, release } = TREBUCHET;
  const beside = 0.17, peg = 0.03, arm = 0.34;
  // The cocked angle, found from the height at which the hook ends.
  let cock = 0.6;
  for (let i = 0; i < 20; i++) cock = Math.asin((pivot - (SHAFT[1] - arm * Math.cos(cock))) / long);
  const pull: Vec3 = [Math.sin(cock), Math.cos(cock), 0];
  const tip: Vec3 = [SHAFT[0] - arm * pull[0], SHAFT[1] - arm * pull[1], BACK];
  const along: Vec3 = [Math.cos(cock), -Math.sin(cock), 0];
  const axle: Vec3 = v3.addScaled(tip, along, -long);
  const onArm = (s: number): Vec3 => v3.addScaled(axle, along, s);

  const lane = BACK + beside - SHAFT[2];
  const facing = arm - peg;
  const hook = b.compound([
    { ...bar([0, 0, 0.3], [0, 0, lane + 0.09], 0.03), density: 400 },
    { ...plank([0.27, 0, 0], [0.24, 0.02, 0.28]), density: 150 },
    { ...plank([-0.13, 0, 0.18], [0.13, 0.02, 0.03]), density: 400 },
    { shape: { type: 'sphere', radius: 0.08 }, pos: [-0.27, 0, 0.18], density: 5000 },
    // The hook reaches into the lane from the side, so that the tip can rise past the end of the shaft.
    plank(v3.add(v3.scale(pull, -facing / 2), [0, 0, lane + 0.09]), [0.028, facing / 2, 0.025], aboutZ(-cock)),
    { ...plank(v3.add(v3.scale(pull, 0.03 - facing), [0, 0, lane + 0.04]), [0.028, 0.03, 0.075], aboutZ(-cock)), friction: 0 },
  ], { at: SHAFT, friction: 0.5, material: p.latch });
  b.hinge(world, hook, SHAFT, [0, 0, -1], { limit: [0, 0.9] });
  // Stops the jelly over the tread.
  b.box([0.025, 0.75, 0.3], { at: [SHAFT[0] + 0.62, PLINTH + 0.75, SHAFT[2]], motion: 'static', friction: 0, material: p.timber });
  for (const z of [SHAFT[2] - 0.36, BACK + beside + 0.2]) b.box([0.03, (SHAFT[1] - PLINTH) / 2 - 0.02, 0.03], { at: [SHAFT[0], (SHAFT[1] + PLINTH) / 2 - 0.04, z], motion: 'static', material: p.timber });

  const half = (long + short) / 2;
  const middle = (long - short) / 2;
  const beam = b.compound([
    plank([0, 0, 0], [half, 0.06, 0.06]),
    { ...bar([long - middle, 0, 0], [long - middle, 0, beside], peg), friction: 0 },
  ], { at: onArm(middle), rot: aboutZ(-cock), mass: timber, friction: 0.3, material: p.latch });
  b.hinge(world, beam, axle, [0, 0, 1]);
  const elbow = onArm(-short);
  const counterweight = b.box([0.3, 0.27, 0.2], { at: [elbow[0], elbow[1] - hang, BACK], mass: heavy, material: p.iron });
  b.visual(counterweight, { type: 'box', half: [0.03, hang / 2, 0.09] }, { pos: [0, hang / 2, 0], material: p.iron });
  b.hinge(beam, counterweight, elbow, [0, 0, 1]);

  // The stone hangs beside the tip on a joint that gives way when the arm swings fastest.
  const cup: Vec3 = v3.add(tip, [0, 0, -0.26]);
  const stone = b.sphere(0.14, { at: cup, mass: load, friction: 0.5, material: p.marble });
  b.ball(beam, stone, cup, { breakForce: release });
  b.visual(beam, { type: 'torus', radius: 0.11, tube: 0.02 }, { pos: [long - middle, -0.09, -0.26], material: p.brass });
  b.visual(beam, { type: 'box', half: [0.035, 0.018, 0.09] }, { pos: [long - middle, -0.09, -0.12], material: p.brass });

  for (const side of [-1, 1]) {
    const z = BACK + side * 0.5;
    for (const lean of [-1, 1]) {
      const leg = bar([axle[0] + lean * 0.75, PLINTH, z], [axle[0], axle[1], z], 0.05);
      b.compound([leg], { at: [0, 0, 0], motion: 'static', material: p.dark });
    }
  }
  b.visual(world, { type: 'cylinder', radius: 0.05, halfLength: 0.56 }, { pos: axle, rot: ALONG_Z, material: p.brass });
  return { hook, stone };
}

// -------------------------------------------------------------------------------------------------------------------------- 7. tower

const TOWER = { x: -2.5, z: BACK - 0.1, storeys: 3, storey: 1.15, half: [0.66, 0.46] as const };
const CRATE = { levels: 6, slat: 0.05, pitch: 0.15 };

/** A crate full of balls on legs so slender that a good blow topples them. Its slats are welded to the corner posts just firmly enough to hold the balls in. */
export function tower(b: SceneBuilder, p: Palette, count: number): { post: number; balls: number[] } {
  const { x, z, storeys, storey, half: [hx, hz] } = TOWER;
  const skin = 0.0005;
  let y = PLINTH;
  for (let s = 0; s < storeys; s++) {
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        b.box([0.04, storey / 2, 0.04], { at: [x + sx * (hx - 0.05), y + skin + storey / 2, z + sz * (hz - 0.05)], density: 450, friction: 0.7, material: p.timber });
      }
    }
    y += storey + 2 * skin;
    b.box([hx, 0.03, hz], { at: [x, y + 0.03, z], density: 450, friction: 0.7, material: p.dark });
    y += 0.06;
  }
  const floor = y;
  const { levels, slat, pitch } = CRATE;
  const tall = levels * pitch;
  const base = b.box([hx + 0.06, 0.025, hz + 0.06], { at: [x, floor + skin + 0.025, z], density: 450, friction: 0.7, material: p.timber });
  const bottom = floor + skin + 0.05;
  const weld = { breakForce: 2000, breakTorque: 200, collide: true };
  const posts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => {
    const at: Vec3 = [x + sx! * hx, bottom + tall / 2, z + sz! * hz];
    const post = b.box([0.03, tall / 2, 0.03], { at, density: 450, material: p.dark });
    b.weld(base, post, [at[0], bottom, at[2]], weld);
    return post;
  });
  const colours = paints(b, ['chalk', 'bone'], { roughness: 0.8, pattern: 1 });
  for (let level = 0; level < levels; level++) {
    const at = bottom + pitch * (level + 0.5);
    for (let side = 0; side < 4; side++) {
      const along = side % 2 === 0; // the slat runs in x
      const sign = side < 2 ? -1 : 1;
      const length = (along ? hx : hz) + (along ? 0.06 : 0.028);
      const offset = 0.0425 + 0.0005;
      const slatAt: Vec3 = along ? [x, at, z + sign * (hz + offset)] : [x - sign * (hx + offset), at, z];
      const body = b.box(along ? [length, slat, 0.012] : [0.012, slat, length], { at: slatAt, density: 450, friction: 0.5, material: colours[(level + side) % 2]! });
      for (const end of [side, (side + 1) % 4]) {
        const post = b.position(posts[end]!);
        b.weld(posts[end]!, body, along ? [post[0], at, slatAt[2]] : [slatAt[0], at, post[2]], weld);
      }
    }
  }

  // The same volume whatever the number, so that more balls are smaller ones.
  const radius = Math.min(0.085, 0.068 * Math.cbrt(240 / count));
  const cell = 2 * radius + 0.004;
  const inner = [hx - 0.032, hz - 0.032] as const; // clear of the corner posts
  const nx = Math.floor((2 * inner[0]) / cell), nz = Math.floor((2 * inner[1]) / cell);
  const sweep = paints(b, ['cerulean', 'verdigris', 'sage', 'ochre', 'vermilion', 'rose', 'plum'], { roughness: 0.3 });
  const balls: number[] = [];
  for (let n = 0; n < count; n++) {
    const i = n % nx, k = Math.floor(n / nx) % nz, j = Math.floor(n / (nx * nz));
    balls.push(b.sphere(radius, {
      at: [x + (i - (nx - 1) / 2) * cell, bottom + 0.002 + radius + j * cell, z + (k - (nz - 1) / 2) * cell],
      density: 220, friction: 0.3, material: sweep[(5 * n + 3 * j) % sweep.length]!,
    }));
  }
  return { post: posts[1]!, balls };
}
