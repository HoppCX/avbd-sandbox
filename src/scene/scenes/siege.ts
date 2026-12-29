// A castle of loose stones and the engine that lays siege to it.
//
// Nothing but weight and friction holds the masonry. Its stones start sunk into each other by the slop that a resting
// contact keeps, so that not one of them stirs before the first shot. The size of the castle does not depend on the number
// of stones: more of them make the masonry finer.

import { SceneBuilder, type Part } from '../builder.ts';
import type { MaterialDesc, Quat, SceneDef, SceneRuntime, Vec3 } from '../types.ts';
import { createRng, type Rng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';
import { PIGMENT, countOption, floor, onAction, paint, paints, read } from './common.ts';

const STONES = countOption('count', 'Stones', 600, 12_000, 1200);

/** Height of a course for 1200 stones, m. Stones are twice as long, and walls one stone thick whatever their length. */
const COURSE = 0.3;
const THICK = 0.42;
const DENSITY = 1900;
const SHOT_DENSITY = 2700;
const FRICTION = 0.8;
/** How deep a stone sits in the one below, and the open joint between two in a course. */
const SINK = 0.002;
const JOINT = 0.0015;

// The front runs along x, with the gate in the middle facing +Z.
const GATE = 1.2;
const TOWER = { radius: 1.35, height: 4.5 };
const CORNER = { radius: 1.05, height: 3.5 };
const WALL = { length: 2.3, height: 2.6 };
const KEEP = { half: 1.35, height: 6.4, z: -4 };
/** Height of the gateway under its beam. */
const DOOR = 2.2;
const BEAM = 0.32;

// The engine stands before the gate and throws toward -Z.
const ENGINE = 13;
const AXLE = 2.3;
const ARM = 3.4;
const SHOT = 0.36;
/** Angle of the arm above the horizontal, rad: wound down for the farthest and the shortest throw, and where it strikes the bar. */
const COCKED = { far: -0.58, near: -0.05 };
const STRIKE = 1.5;
/** Speed at which a stone leaves the cup, m/s. */
const SPEED = { far: 22, near: 11 };
/** N m. Enough to reach any of these speeds well before the bar. */
const TORQUE = 130_000;
/** rad/s: winding the arm down, turning the engine. rad: how far it turns to each side. */
const WIND = 1.2;
const TURN = 0.35;
const SWEEP = 0.55;
/** What it aims at until someone takes over: the turn to the left in rad, and the strength from 0 to 1. */
const AIMS = [[0.2, 0.28], [0, 0.06], [-0.2, 0.3], [0, 0.72], [-0.38, 0.12], [0.5, 0.2]] as const;

interface Mason { b: SceneBuilder; rng: Rng; course: number; stone: readonly number[] }

/** Courses that fill a height, and the height of one. */
function courses(height: number, course: number): { levels: number; tall: number } {
  const levels = Math.max(3, Math.round(height / course));
  return { levels, tall: height / levels };
}
/** Centre of a course above the foot of the wall. */
const level = (n: number, tall: number): number => (n + 0.5) * tall - (n + 1) * SINK;

const about = (angle: number): Quat => quat.fromAxisAngle([0, 1, 0], angle);
/** Horizontal direction at an angle from +Z towards +X. */
const heading = (angle: number): Vec3 => [Math.sin(angle), 0, Math.cos(angle)];

interface Tower {
  /** The stone at the front of a course near height y. */
  front(y: number): number;
  /** The stone of the battlements at the back, and the height of its top. */
  back: number;
  top: number;
}

/** A round tower with battlements. Its stones collide as boxes and are drawn as the wedges that fill the ring. */
function tower({ b, rng, course, stone }: Mason, x: number, { radius, height }: { radius: number; height: number }, mast?: Part): Tower {
  const { levels, tall } = courses(height, course);
  const count = 4 * Math.max(3, Math.round((Math.PI * (radius - THICK / 2)) / (4 * course)));
  const step = (2 * Math.PI) / count;
  const facing: number[] = [];
  let back = -1;
  for (let n = 0; n <= levels; n++) {
    // The last full course stands out a little, and carries the battlements: every other stone.
    const outer = radius + (n >= levels - 1 ? 0.09 : 0);
    const middle = outer - THICK / 2;
    const half: Vec3 = [(outer - THICK) * Math.tan(step / 2) - JOINT / 2, tall / 2, THICK / 2];
    for (let i = 0; i < count; i += n === levels ? 2 : 1) {
      const angle = (i + (n % 2) / 2) * step;
      const material = rng.pick(stone);
      const last = n === levels && i === count / 2;
      const parts: Part[] = [{ shape: { type: 'box', half }, visible: false }];
      if (last && mast) parts.push({ ...mast, pos: v3.add(mast.pos ?? [0, 0, 0], [0, tall / 2, 0]) });
      const id = b.compound(parts, {
        at: v3.addScaled([x, level(n, tall), 0], heading(angle), middle), rot: about(angle), density: DENSITY, friction: FRICTION, material,
      });
      if (i === 0) facing.push(id);
      if (last) back = id;
      // Two boxes, each flush with one side of the wedge, that meet in a ridge down its middle.
      const wide = (outer * Math.tan(step / 2)) / 2;
      for (const side of [-1, 1]) {
        const face = side * (step / 2 - JOINT / 2 / middle);
        const pos = v3.addScaled(v3.addScaled([0, 0, -middle], heading(face), middle), [Math.cos(face), 0, -Math.sin(face)], -side * wide);
        b.visual(id, { type: 'box', half: [wide, tall / 2 - (side < 0 ? 0.0006 : 0), THICK / 2] }, { pos, rot: about(face), material });
      }
    }
  }
  // Even courses have a stone right at the front.
  return { front: (y) => facing[2 * Math.floor(y / (tall - SINK) / 2)]!, back, top: level(levels, tall) + tall / 2 };
}

interface Run { from: Vec3; to: Vec3; height: number; battlements?: boolean; }

/** A straight wall in running bond along x. */
function wall({ b, rng, course, stone }: Mason, { from, to, height, battlements = true }: Run): void {
  const { levels, tall } = courses(height, course);
  const span = v3.distance(from, to);
  const along = v3.normalize(v3.sub(to, from));
  const rot = quat.fromTo([1, 0, 0], along);
  const count = Math.max(1, Math.round(span / (2 * course)));
  for (let n = 0; n <= levels; n++) {
    if (n === levels && !battlements) break;
    const edges = [0];
    for (let k = n % 2 === 0 ? 1 : 0.5; k < count; k++) edges.push(k / count);
    edges.push(1);
    for (let i = 0; i + 1 < edges.length; i += n === levels ? 2 : 1) {
      const at = v3.addScaled(from, along, ((edges[i]! + edges[i + 1]!) / 2) * span);
      b.box([((edges[i + 1]! - edges[i]!) * span - JOINT) / 2, tall / 2, THICK / 2], {
        at: v3.add(at, [0, level(n, tall), 0]), rot, density: DENSITY, friction: FRICTION, material: rng.pick(stone),
      });
    }
  }
}

/** The square tower behind the gate. Its walls overlap at the corners in turn, course by course. */
function keep({ b, rng, course, stone }: Mason, mast: Part): { bearer: number; top: number } {
  const { half, height, z } = KEEP;
  let bearer = -1;
  const { levels, tall } = courses(height, course);
  // Joints of one course have to stay clear of those in the next, which is the same wall seen in a mirror.
  const clearance = (k: number): number => { const f = ((THICK * k) / (2 * half - THICK)) % 1; return Math.min(f, 1 - f); };
  const target = Math.round((2 * half - THICK) / (2 * course));
  const count = [target, target + 1, target - 1].reduce((best, k) => (k > 1 && clearance(k) > clearance(best) + 0.05 ? k : best));
  for (let n = 0; n <= levels; n++) {
    const mirror = n % 2 === 0 ? 1 : -1;
    const edge = half + (n >= levels - 1 ? 0.09 : 0);
    const span = 2 * edge - THICK;
    for (let side = 0; side < 4; side++) {
      for (let i = 0; i < count; i++) {
        if (n === levels && i % 2 === 1) continue;
        const u = mirror * (-edge + ((i + 0.5) * span) / count);
        const angle = (side * Math.PI) / 2;
        const out = v3.scale(heading(angle), edge - THICK / 2);
        const at = v3.addScaled(out, [Math.cos(angle), 0, -Math.sin(angle)], u);
        const parts: Part[] = [{ shape: { type: 'box', half: [(span / count - JOINT) / 2, tall / 2, THICK / 2 - JOINT / 2] } }];
        const flagged = n === levels && side === 2 && i === 0;
        if (flagged) parts.push({ ...mast, pos: v3.add(mast.pos ?? [0, 0, 0], [0, tall / 2, 0]) });
        const id = b.compound(parts, {
          at: [at[0], level(n, tall), z + at[2]], rot: about(angle), density: DENSITY, friction: FRICTION, material: rng.pick(stone),
        });
        if (flagged) bearer = id;
      }
    }
  }
  return { bearer, top: level(levels, tall) + tall / 2 };
}

const MAST = 1.7;
const mast = (material: number): Part => ({
  shape: { type: 'capsule', radius: 0.028, halfLength: MAST / 2 }, pos: [0, MAST / 2 - 0.03, 0], density: 500, material,
});

/** A pennant on the mast of a stone of the battlements, and the wind that belongs to it. */
function pennant(b: SceneBuilder, bearer: number, top: number, material: number): (rt: SceneRuntime) => void {
  const [x, , z] = b.position(bearer);
  const nx = 12;
  const ny = 6;
  const from: Vec3 = [x + 0.05, top + MAST - 0.62, z];
  const cloth = b.cloth({
    origin: from, u: [0.1, 0, 0], v: [0, 0.1, 0], nx, ny, mass: 0.12, radius: 0.018, stretch: 300, shear: 100, bend: 0, damping: 0.02, material,
    // Cut to a point.
    drape: ([px, py, pz], i) => [px, from[1] + 0.25 + (py - from[1] - 0.25) * (1 - (0.85 * i) / (nx - 1)), pz],
  });
  for (let j = 0; j < ny; j++) b.ball(bearer, cloth.at(0, j), b.position(cloth.at(0, j)));
  return (rt) => {
    const gust = 1 + 0.3 * Math.sin(1.3 * rt.time + x) + 0.2 * Math.sin(3.7 * rt.time + z);
    // Ends above the battlements, so that it never pushes a stone.
    rt.field({
      kind: 'wind', center: [x, top + MAST - 0.35, z], radius: MAST - 0.35, strength: 16 * gust * DEFAULT_PARAMS.dt,
      direction: [1, 0.1, 0.5 * Math.sin(6.1 * rt.time + 3 * x)],
    });
  };
}

/** A long banner that hangs from a rod before the front of a tower. */
function banner(b: SceneBuilder, bearer: number, x: number, z: number, top: number, wood: number, material: number): void {
  const rod = b.capsule(0.028, 0.48, { at: [x, top, z], rot: quat.fromAxisAngle([0, 0, 1], Math.PI / 2), density: 600, material: wood });
  b.weld(bearer, rod, [x, top, z - 0.08], { breakForce: 6000, collide: true });
  const nx = 8;
  const ny = 16;
  const cloth = b.cloth({
    origin: [x - 0.42, top - 0.05 - 0.12 * (ny - 1), z], u: [0.12, 0, 0], v: [0, 0.12, 0], nx, ny,
    mass: 0.6, radius: 0.02, stretch: 700, shear: 200, bend: 0, damping: 0.05, material,
  });
  for (let i = 0; i < nx; i++) b.ball(rod, cloth.at(i, ny - 1), b.position(cloth.at(i, ny - 1)));
}

/** A beam on two posts with a wall on top, a door of two barred leaves, and a bridge that hangs from the beam on chains. */
function gatehouse(mason: Mason, iron: number): void {
  const { b } = mason;
  const wood = paints(b, ['umber', 'sienna'], { roughness: 0.85, pattern: 1 });
  const timber = { density: 800, friction: FRICTION };
  const width = GATE - 0.04;
  const post = 0.12;
  const beam = b.box([width, BEAM / 2, THICK / 2], { ...timber, at: [0, DOOR + BEAM / 2 - 2 * SINK, 0], material: wood[0]! });
  wall(mason, { from: [-width, DOOR + BEAM - 2 * SINK, 0], to: [width, DOOR + BEAM - 2 * SINK, 0], height: 1.1 });

  const PLANKS = 3;
  const half = 0.03;
  const inside = width - 2 * post - 0.008;
  const plank = (inside - 0.003) / PLANKS;
  const tall = DOOR / 2 - 0.02;
  const innermost: number[] = [];
  for (const side of [-1, 1]) {
    const jamb = b.box([post, DOOR / 2, THICK / 2], { ...timber, at: [side * (width - post), DOOR / 2 - SINK, 0], material: wood[0]! });
    let previous = -1;
    for (let k = 0; k < PLANKS; k++) {
      const x = side * (inside - (k + 0.5) * plank);
      const id = b.box([plank / 2 - 0.002, tall, half], { ...timber, at: [x, DOOR / 2, 0], material: wood[1]! });
      const edge = x + (side * plank) / 2;
      for (const y of [0.4, DOOR - 0.4]) {
        // Straps of the hinges, a piece on every plank.
        b.visual(id, { type: 'box', half: [plank / 2 - 0.002, 0.05, half + 0.008] }, { pos: [0, y - DOOR / 2, 0], material: iron });
        if (k === 0) b.hinge(jamb, id, [edge, y, 0], [0, 1, 0], { breakForce: 30_000, collide: true });
        else b.weld(previous, id, [edge, y, 0], { breakForce: 12_000, collide: true });
      }
      previous = id;
    }
    innermost.push(previous);
  }
  const bar = b.box([0.72, 0.08, 0.05], { ...timber, at: [0, 1.15, -half - 0.055], material: wood[0]! });
  innermost.forEach((id, i) => b.weld(id, bar, [(i - 0.5) * plank, 1.15, -half], { breakForce: 15_000, collide: true }));

  // The bridge rests half lowered: two chains carry it. It is light, or they would pull the beam forward.
  const BOARDS = 5;
  const board = 0.5;
  const foot: Vec3 = [0, 0.12, 0.34];
  const out: Vec3 = [0, Math.sin(0.3), Math.cos(0.3)];
  let previous = b.anchorBody();
  for (let k = 0; k < BOARDS; k++) {
    const id = b.box([0.86, 0.045, board / 2 - 0.004], {
      ...timber, density: 450, at: v3.addScaled(foot, out, (k + 0.5) * board), rot: quat.fromAxisAngle([1, 0, 0], -0.3), material: wood[k % 2]!,
    });
    const joint = v3.addScaled(foot, out, k * board);
    if (k === 0) b.hinge(previous, id, joint, [1, 0, 0], { breakForce: 60_000 });
    else b.weld(previous, id, joint, { breakForce: 25_000, collide: true });
    previous = id;
  }
  const LINKS = 13;
  for (const side of [-1, 1]) {
    const low = v3.add(v3.addScaled(foot, out, (BOARDS - 0.3) * board), [side * 0.8, 0.06, 0]);
    const high: Vec3 = [side * 0.8, DOOR + BEAM * 0.7, THICK / 2 + 0.03];
    // The slight curve in which its weight leaves a chain under this load.
    const points = Array.from({ length: LINKS + 1 }, (_, i): Vec3 => {
      const t = i / LINKS;
      return v3.add(v3.lerp(high, low, t), [0, -0.07 * t * (1 - t), 0]);
    });
    b.chain(points, { radius: 0.022, linkMass: 0.5, material: iron, from: beam, to: previous });
  }
}

/** A stone thrower on a turntable. A motor stands in for its twisted ropes, winds it down again, and the next stone rolls into the cup. */
function engine(b: SceneBuilder, iron: number): (rt: SceneRuntime) => void {
  const wood = paints(b, ['sienna', 'umber'], { roughness: 0.85, pattern: 1 });
  const pad = paint(b, 'vermilion', { roughness: 0.9 });
  const shotDesc: MaterialDesc = { color: [...PIGMENT.slate], roughness: 0.9, pattern: 3 };
  const family = b.newFamily();
  const box = (half: Vec3, pos: Vec3, material: number, rot?: Quat): Part => ({ shape: { type: 'box', half }, pos, material, ...(rot && { rot }) });

  // The bar that stops the arm, half way up it.
  const stop = 1.15;
  const barAt: Vec3 = [0, AXLE + stop * Math.sin(STRIKE) + 0.17 * Math.cos(STRIKE), stop * Math.cos(STRIKE) - 0.17 * Math.sin(STRIKE)];
  const lean = Math.atan2(barAt[2] + 1.5, barAt[1]);
  const base = b.compound([-1, 1].flatMap((side): Part[] => [
    box([0.09, 0.09, 1.9], [side * 0.52, 0.1, 0], wood[0]!),
    box([0.08, (barAt[1] + 0.1) / 2, 0.11], [side * 0.52, (barAt[1] + 0.1) / 2, 0.02], wood[0]!),
    box([0.06, Math.hypot(barAt[1], barAt[2] + 1.5) / 2, 0.06], [side * 0.52, barAt[1] / 2, (barAt[2] - 1.5) / 2], wood[1]!, quat.fromAxisAngle([1, 0, 0], lean)),
  ]).concat([
    box([0.62, 0.08, 0.09], [0, 0.1, 1.7], wood[1]!), box([0.62, 0.08, 0.09], [0, 0.1, -1.6], wood[1]!),
    box([0.6, 0.1, 0.08], barAt, wood[1]!),
  ]), { at: [0, 0, ENGINE], motion: 'kinematic', family });
  b.visual(base, { type: 'box', half: [0.2, 0.12, 0.1] }, { pos: barAt, material: pad });
  b.visual(base, { type: 'cylinder', radius: 0.07, halfLength: 0.68 }, { pos: [0, AXLE, 0], rot: quat.fromAxisAngle([0, 0, 1], Math.PI / 2), material: iron });

  // In the frame of the arm +Z runs out to the cup and +Y is the way it throws.
  const pose = (angle: number): Quat => quat.fromAxisAngle([1, 0, 0], -angle);
  const lip = SHOT + 0.05;
  const seat = 0.13;
  const arm = b.compound([
    { shape: { type: 'box', half: [0.075, 0.09, (ARM + 0.9) / 2] }, pos: [0, 0, (ARM - 0.9) / 2], material: wood[1]!, density: 500 },
    { shape: { type: 'box', half: [0.32, 0.3, 0.26] }, pos: [0, 0, -0.95], material: iron, density: 1500 },
    { shape: { type: 'box', half: [lip, 0.03, lip] }, pos: [0, seat - 0.03, ARM], material: wood[0]!, density: 300 },
    ...[-1, 1].flatMap((side): Part[] => [
      { shape: { type: 'box', half: [lip + 0.03, 0.18, 0.025] }, pos: [0, seat + 0.15, ARM + side * lip], material: wood[0]!, density: 300 },
      { shape: { type: 'box', half: [0.025, 0.18, lip] }, pos: [side * lip, seat + 0.15, ARM], material: wood[0]!, density: 300 },
    ]),
  ], { at: [0, AXLE, ENGINE], rot: pose(COCKED.far), family, friction: 0.3 });
  const span = STRIKE - COCKED.far;
  const motor = b.hinge(base, arm, [0, AXLE, ENGINE], [-1, 0, 0], { limit: [0, span], motor: { speed: 0, maxTorque: TORQUE } });
  /** Where a stone lies in the cup, for an engine turned by `turn` whose arm has come up by `angle`. */
  const cup = (turn: number, angle: number, lift = 0): Vec3 => {
    const local = v3.add([0, AXLE, 0], quat.rotate(pose(COCKED.far + angle), [0, seat + SHOT - SINK + lift, ARM]));
    return v3.add([0, 0, ENGINE], quat.rotate(about(turn), local));
  };
  b.sphere(SHOT, { at: cup(0, 0), density: SHOT_DENSITY, friction: 0.5, material: b.material(shotDesc) });

  // What the script has ordered. It cannot see where the engine is, but the motor is strong enough to be believed.
  const m = b.memory({
    turn: 0, angle: 0, strength: 1, phase: 'ready' as 'ready' | 'throw' | 'wind',
    /** Tick before which the present phase does not end. */
    until: 90,
    shots: 0, manned: false, ordered: false,
  });
  const order = onAction(() => { m.ordered = true; });
  const { dt } = DEFAULT_PARAMS;
  const toward = (from: number, to: number, most: number): number => from + Math.max(-most, Math.min(most, to - from));
  return (rt) => {
    const { x, y } = rt.input;
    order(rt);
    m.manned ||= x !== 0 || y !== 0 || m.ordered;
    const [aimTurn, aimStrength] = AIMS[m.shots % AIMS.length]!;
    const before = m.turn;
    if (m.phase !== 'throw') {
      m.turn = m.manned ? Math.max(-SWEEP, Math.min(SWEEP, m.turn - TURN * dt * x)) : toward(m.turn, aimTurn, TURN * dt);
      m.strength = m.manned ? Math.max(0, Math.min(1, m.strength + 0.6 * dt * y)) : toward(m.strength, aimStrength, 0.8 * dt);
      // The arm shows the strength: wound down all the way for the farthest throw.
      const rest = (1 - m.strength) * (COCKED.near - COCKED.far);
      const lift = toward(m.angle, rest, WIND * dt);
      rt.setMotorSpeed(motor, (lift - m.angle) / dt);
      const wound = lift === rest && m.angle === rest;
      m.angle = lift;
      if (m.phase === 'wind' && wound) {
        rt.spawn({ shape: { type: 'sphere', radius: SHOT }, pos: cup(m.turn, m.angle, 0.06), density: SHOT_DENSITY, friction: 0.5, material: shotDesc });
        m.phase = 'ready';
        m.until = rt.tick + 40;
      } else if (m.phase === 'ready' && wound && rt.tick >= m.until && (m.ordered || (!m.manned && m.shots < AIMS.length && m.turn === aimTurn && m.strength === aimStrength))) {
        const speed = (SPEED.near + m.strength * (SPEED.far - SPEED.near)) / ARM;
        rt.setMotorSpeed(motor, speed);
        m.phase = 'throw';
        m.until = rt.tick + Math.ceil(((span - m.angle) / speed + 0.9) / dt);
        m.shots++;
        m.ordered = false;
      }
    } else if (rt.tick >= m.until) {
      m.angle = span;
      m.phase = 'wind';
    }
    rt.setBodyVelocity(base, [0, 0, 0], [0, (m.turn - before) / dt, 0]);
  };
}

export const siege: SceneDef = {
  id: 'siege',
  title: 'Siege',
  category: 'showpieces',
  caption: 'A castle of loose stones, held up by nothing but weight and friction. It stands perfectly still until the first shot, and then gives way only where it is hit.',
  hint: 'Space looses a stone, A and D turn the engine, W and S throw farther or shorter. Or throw something yourself.',
  keys: ['w', 'a', 's', 'd', ' '],
  controls: { left: { x: { label: 'Turn', ends: ['left', 'right'] }, y: { label: 'Range', ends: ['shorter', 'farther'] } }, action: 'Loose' },
  options: [STONES],
  build(options) {
    const course = COURSE * Math.sqrt(1200 / read(options, STONES));
    const b = new SceneBuilder();
    const rng = createRng(1097);
    floor(b, [0.64, 0.67, 0.52], 0.8);
    const stone = paints(b, ['bone', 'bone', 'chalk'], { roughness: 0.92, pattern: 3 });
    stone.push(paint(b, [0.8, 0.75, 0.65], { roughness: 0.92, pattern: 3 }));
    const mason: Mason = { b, rng, course, stone };

    const inner = GATE + TOWER.radius;
    const wallFrom = GATE + 2 * TOWER.radius + 0.04;
    const iron = paint(b, 'iron', { roughness: 0.45, metalness: 0.7 });
    const pole = paint(b, 'umber', { roughness: 0.8 });
    const cloths = paints(b, ['vermilion', 'prussian'], { roughness: 0.85 });
    const winds: ((rt: SceneRuntime) => void)[] = [];
    for (const side of [-1, 1]) {
      const x = side * inner;
      const beside = tower(mason, x, TOWER, mast(pole));
      winds.push(pennant(b, beside.back, beside.top, cloths[0]!));
      banner(b, beside.front(3.6), x, TOWER.radius + 0.09, 3.6, pole, cloths[side < 0 ? 0 : 1]!);
      wall(mason, { from: [side * wallFrom, 0, 0], to: [side * (wallFrom + WALL.length), 0, 0], height: WALL.height });
      tower(mason, side * (wallFrom + WALL.length + 0.04 + CORNER.radius), CORNER);
    }
    const high = keep(mason, mast(pole));
    winds.push(pennant(b, high.bearer, high.top, cloths[0]!));
    gatehouse(mason, iron);

    const crew = engine(b, iron);
    b.script((rt) => {
      crew(rt);
      for (const blow of winds) blow(rt);
    });
    b.params({ substeps: 2 });
    b.camera({ target: [-0.4, 2, 5], distance: 21.5, yaw: 0.62, pitch: 0.19 });
    return b.build();
  },
};
