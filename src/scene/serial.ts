// A world as a file or as the end of a link: "AVBD", one byte for the version, and the rest compressed. docs/WORLDS.md describes every byte.
//
// Files and links come from strangers. Reading believes nothing: every count, index and number is checked before it is used, memory is only set
// aside for what is really there, and whatever is wrong ends in a WorldFormatError with a sentence for the person who opened it.
import { DEFAULT_PARAMS, MOST_GRAVITY, MOST_WIND, PARAM_LIMITS } from '../sim/defaults.ts';
import { MOST_VERTICES, hullMass, hullOf, hullRadius } from '../math/hull.ts';
import { solidProperties } from './builder.ts';
import { Reader, Table, Writer } from './serial-bytes.ts';
import { LARGEST_FILE, WorldFormatError } from './serial-limits.ts';
import type {
  AngularMode, BendDesc, BodyDesc, CameraDesc, ColliderDesc, JointDesc, MaterialDesc, Motion, Quat, SceneDesc, SolverParams, SpringDesc, SpringMode, SurfaceDesc, TetDesc,
  Vec3, VisualDesc, VisualShape,
} from './types.ts';

export { WorldFormatError } from './serial-limits.ts';

/** The scene of the catalogue that a world began as. Its script goes on running in the world, so it has to find its bodies and joints again. */
export interface Origin {
  scene: string;
  options: Record<string, number>;
  /** Ticks since the scene began. */
  tick: number;
  /** For every body and joint of the world its index in that scene, or -1. */
  bodies: ArrayLike<number>;
  joints: ArrayLike<number>;
  /** The same for springs, ropes and rods. Worlds of version 1 do not have it; their scripts cannot turn a winch. */
  springs?: ArrayLike<number>;
  /** SceneDesc.memory as JSON, or nothing. See recall() in serial-freeze.ts. */
  memory: string;
}

export interface SavedWorld {
  title: string;
  /** Without its script. */
  scene: SceneDesc;
  origin: Origin | null;
  /** Time stood still when it was saved, and does so again when it is opened. */
  still: boolean;
}

/** The most that is opened. The first five leave the largest scenes of the catalogue some room. */
export const MOST = {
  bodies: 262_144, colliders: 524_288, visuals: 524_288, joints: 262_144, springs: 524_288, tets: 524_288, bends: 1_048_576, triangles: 1_048_576,
  /** Every solid is tested against every plane, and all planes go into one uniform buffer. */
  planes: 64,
  /** Different ones. Every hull is checked, which takes up to a millisecond, and has a record of up to 5 kB on the graphics card. */
  hulls: 4096,
  surfaces: 4096, materials: 4096, spare: 65_536, title: 200, memory: 65_536,
  /** Bytes, compressed and not. */
  file: LARGEST_FILE, content: 128 * 2 ** 20,
} as const;
/** Metres from the origin, along each axis. What is further away is lost and is not saved. */
export const FARTHEST = 10_000;
/** m/s and rad/s. */
export const FASTEST = 2000;

const MAGIC = [0x41, 0x56, 0x42, 0x44]; // AVBD
/** The latest that is read. A world is written as the first in which everything it has could be said, so that pages which are still open can read it. */
const VERSION = 4;
/** Steps of a position (m), of a velocity (m/s, rad/s) and of the small components of a rotation. */
const PLACE = 2 ** -16;
const PACE = 2 ** -10;
const TURN = Math.SQRT1_2 / 32767;
/** Entries handled between two chances to do something else. */
const SLICE = 128;

const MOTIONS: readonly Motion[] = ['dynamic', 'static', 'kinematic'];
const SHAPES = ['box', 'sphere', 'capsule', 'plane', 'cylinder', 'torus', 'hull'] as const satisfies readonly VisualShape['type'][];
const ANGULAR = ['free', 'fixed', 'hinge', 'cone'] as const satisfies readonly AngularMode['type'][];
const SPRINGS: readonly SpringMode[] = ['spring', 'rope', 'rod'];
/** The place in this list is what the file says, so new parameters go to the end. */
const PARAMETERS = [
  'dt', 'substeps', 'iterations', 'alpha', 'contactAlpha', 'beta', 'gamma', 'kStart', 'kMax', 'vbdStiffness', 'frictionScale', 'linearDamping', 'angularDamping',
  'contactSlop', 'gravity', 'method', 'stiffnessRescaling', 'postStabilize', 'wind', 'airDensity',
] as const satisfies readonly (keyof SolverParams)[];

const BODY = { MOTION: 3, SOLID: 4, AS_IT_COLLIDES: 8, GRAVITY: 16 } as const;
/** The first four shapes are the first there were; the upper half of the number of a shape has gone where there was room. */
const COLLIDER = { SHAPE: 3, PLACED: 4, FRICTIONS: 8, FILTER: 16, FAMILY: 32, MORE_SHAPE: 6 } as const;
const STATE = { TURNED: 1, MOVING: 2, SPINNING: 4, LARGEST: 3 } as const;
const JOINT = {
  X: 1, Y: 2, Z: 4, TRAVEL: 8, ANGULAR: 4, LIMIT: 64, MOTOR: 128, SOFT: 256, SOFT_TURN: 512, FORCE: 1024, TORQUE: 2048, COLLIDE: 4096,
} as const;
const SPRING = { MODE: 3, BREAKS: 4, OFF_CENTRE: 8, FIRM: 16 } as const;
const SURFACE = { TWO_SIDED: 1, TEARS: 2, MAPPED: 4, SIZED: 8, SOLID: 16, SELF: 32, AIR: 64 } as const;
/** Added to the pattern of a material that has a byte for its sheerness. */
const SHEER = 64;

const BIG = 3e38;
const isPlaced = (o: { pos: Vec3; rot: Quat }): boolean => o.pos.some((x) => x !== 0) || o.rot.some((x, i) => x !== (i === 3 ? 1 : 0));
const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b));

// ---------------------------------------------------------------------------------------------------------------------- writing

function writeShape(w: Writer, s: VisualShape): void {
  switch (s.type) {
    case 'box': w.f32(...s.half); break;
    case 'sphere': w.f32(s.radius); break;
    case 'capsule': case 'cylinder': w.f32(s.radius, s.halfLength); break;
    case 'torus': w.f32(s.radius, s.tube); break;
    case 'hull': w.u8(s.points.length); for (const p of s.points) w.f32(...p); break;
    case 'plane': break;
  }
}

function writeCollider(w: Writer, c: ColliderDesc): void {
  const placed = isPlaced(c), filtered = c.group !== 1 || c.mask !== 0xffff, frictions = c.frictionDynamic !== c.frictionStatic;
  const shape = SHAPES.indexOf(c.shape.type);
  w.u8((shape & COLLIDER.SHAPE) | ((shape >> 2) << COLLIDER.MORE_SHAPE) | (placed ? COLLIDER.PLACED : 0) | (frictions ? COLLIDER.FRICTIONS : 0) | (filtered ? COLLIDER.FILTER : 0) | (c.family ? COLLIDER.FAMILY : 0));
  writeShape(w, c.shape);
  if (placed) w.f32(...c.pos, ...c.rot);
  w.f32(c.frictionStatic);
  if (frictions) w.f32(c.frictionDynamic);
  if (filtered) { w.u16(c.group); w.u16(c.mask); }
  if (c.family) w.count(c.family);
}

/** The density with which a body is nothing but its one collider, filled evenly, or 0. */
function densityOf(b: BodyDesc, colliders: readonly ColliderDesc[]): number {
  const [c] = colliders;
  if (b.motion !== 'dynamic' || colliders.length !== 1 || !c || c.shape.type === 'plane' || isPlaced(c)) return 0;
  const { volume, moments } = solidProperties(c.shape);
  const density = b.mass / volume;
  return moments.every((m, i) => same(m * density, b.inertia[i]!)) ? density : 0;
}

const looksLike = (v: VisualDesc, c: ColliderDesc | undefined): boolean =>
  c !== undefined && JSON.stringify([v.shape, v.pos, v.rot]) === JSON.stringify([c.shape, c.pos, c.rot]);

/** All of a body but where it is and where it is going. */
function writeKind(w: Writer, b: BodyDesc, colliders: readonly ColliderDesc[], visuals: readonly VisualDesc[], material: (index: number) => number): void {
  const density = densityOf(b, colliders);
  const alike = visuals.length === colliders.length && visuals.every((v, i) => looksLike(v, colliders[i]));
  const weightless = b.gravityScale !== 1;
  w.u8(MOTIONS.indexOf(b.motion) | (density ? BODY.SOLID : 0) | (alike ? BODY.AS_IT_COLLIDES : 0) | (weightless ? BODY.GRAVITY : 0));
  if (weightless) w.f32(b.gravityScale);
  if (density) w.f32(density);
  else {
    if (b.motion === 'dynamic') w.f32(b.mass, ...b.inertia);
    w.count(colliders.length);
  }
  for (const c of colliders) writeCollider(w, c);
  if (!alike) w.count(visuals.length);
  for (const v of visuals) {
    if (!alike) {
      const placed = isPlaced(v);
      w.u8(SHAPES.indexOf(v.shape.type) * 2 + (placed ? 1 : 0));
      writeShape(w, v.shape);
      if (placed) w.f32(...v.pos, ...v.rot);
    }
    w.count(material(v.material));
  }
}

function writeMaterial(w: Writer, m: MaterialDesc): void {
  for (const x of m.color) w.u8(Math.round(Math.min(1, Math.max(0, x)) * 255));
  w.u8(Math.round((m.roughness ?? 0.6) * 255));
  w.u8(Math.round((m.metalness ?? 0) * 255));
  w.f32(m.emissive ?? 0);
  w.u8((m.pattern ?? 0) + (m.sheer === undefined ? 0 : SHEER));
  if (m.sheer !== undefined) w.u8(Math.round(Math.min(1, Math.max(0, m.sheer)) * 255));
}

function writeJointKind(w: Writer, j: JointDesc): void {
  const { angular } = j, hinge = angular.type === 'hinge' ? angular : null;
  const soft = Number.isFinite(j.linearStiffness), softTurn = Number.isFinite(j.angularStiffness);
  const force = Number.isFinite(j.breakForce), torque = Number.isFinite(j.breakTorque);
  w.count(
    (j.linear[0] ? JOINT.X : 0) | (j.linear[1] ? JOINT.Y : 0) | (j.linear[2] ? JOINT.Z : 0) | (j.sliderLimit ? JOINT.TRAVEL : 0) | (ANGULAR.indexOf(angular.type) << JOINT.ANGULAR)
    | (hinge?.limit ? JOINT.LIMIT : 0) | (hinge?.motor ? JOINT.MOTOR : 0) | (soft ? JOINT.SOFT : 0) | (softTurn ? JOINT.SOFT_TURN : 0) | (force ? JOINT.FORCE : 0)
    | (torque ? JOINT.TORQUE : 0) | (j.collide ? JOINT.COLLIDE : 0),
  );
  w.f32(...j.anchorA, ...j.anchorB, ...j.frameA, ...j.frameB);
  if (j.sliderLimit) w.f32(...j.sliderLimit);
  if (hinge?.limit) w.f32(...hinge.limit);
  if (hinge?.motor) w.f32(hinge.motor.speed, hinge.motor.maxTorque);
  if (angular.type === 'cone') w.f32(angular.swing, ...angular.twist);
  if (soft) w.f32(j.linearStiffness);
  if (softTurn) w.f32(j.angularStiffness);
  if (force) w.f32(j.breakForce);
  if (torque) w.f32(j.breakTorque);
}

function writeSpringKind(w: Writer, s: SpringDesc, material: (index: number) => number): void {
  const breaks = Number.isFinite(s.breakForce), offCentre = [...s.anchorA, ...s.anchorB].some((x) => x !== 0);
  w.u8(SPRINGS.indexOf(s.mode) | (breaks ? SPRING.BREAKS : 0) | (offCentre ? SPRING.OFF_CENTRE : 0) | (s.firm ? SPRING.FIRM : 0));
  if (s.mode === 'spring') w.f32(s.stiffness);
  w.f32(s.damping, s.radius);
  if (breaks) w.f32(s.breakForce);
  if (offCentre) w.f32(...s.anchorA, ...s.anchorB);
  if (s.radius > 0) w.count(material(s.material));
}

/** Calls `each` for 0, 1, 2 ... and lets others have their turn in between. */
export function* sliced(n: number, each: (i: number) => void): Generator<void> {
  for (let i = 0; i < n; i++) {
    each(i);
    if (i % SLICE === SLICE - 1) yield;
  }
}

/** Whole numbers as differences from the one before. */
function* writeColumn(w: Writer, n: number, value: (i: number) => number): Generator<void> {
  let before = 0;
  yield* sliced(n, (i) => {
    const x = value(i);
    w.signed(x - before);
    before = x;
  });
}

/** By body, in the order they come. */
function* groups<T extends { body: number }>(bodies: number, list: readonly T[]): Generator<void, T[][]> {
  const out: T[][] = [];
  yield* sliced(bodies, () => { out.push([]); });
  yield* sliced(list.length, (i) => { out[list[i]!.body]!.push(list[i]!); });
  return out;
}

function* writeBodies(w: Writer, scene: SceneDesc, material: (index: number) => number): Generator<void> {
  const { bodies } = scene, n = bodies.length;
  const colliders = yield* groups(n, scene.colliders), visuals = yield* groups(n, scene.visuals);
  const kinds = new Table(), kind = new Uint32Array(n);
  yield* sliced(n, (i) => { kind[i] = kinds.add((k) => writeKind(k, bodies[i]!, colliders[i]!, visuals[i]!, material)); });
  kinds.writeTo(w);
  w.count(n);
  yield* writeColumn(w, n, (i) => kind[i]!);

  const steps = (v: Vec3, step: number): Vec3 => [Math.round(v[0] / step), Math.round(v[1] / step), Math.round(v[2] / step)];
  const moves = (v: Vec3): boolean => steps(v, PACE).some((x) => x !== 0);
  const largest = (q: Quat): number => q.reduce((best, x, i) => (Math.abs(x) > Math.abs(q[best]!) ? i : best), 3);
  const small = (q: Quat): number[] => {
    const at = largest(q), sign = q[at]! < 0 ? -1 : 1;
    return q.filter((_, i) => i !== at).map((x) => Math.max(-32767, Math.min(32767, Math.round((sign * x) / TURN))));
  };
  const state = new Uint8Array(n);
  yield* sliced(n, (i) => {
    const b = bodies[i]!, at = largest(b.rot);
    state[i] = (at !== 3 || small(b.rot).some((x) => x !== 0) ? STATE.TURNED | (at << STATE.LARGEST) : 0) | (moves(b.linVel) ? STATE.MOVING : 0) | (moves(b.angVel) ? STATE.SPINNING : 0);
    w.u8(state[i]!);
  });
  for (const axis of [0, 1, 2]) yield* writeColumn(w, n, (i) => Math.round(bodies[i]!.pos[axis]! / PLACE));
  yield* sliced(n, (i) => { if (state[i]! & STATE.TURNED) for (const x of small(bodies[i]!.rot)) w.i16(x); });
  yield* sliced(n, (i) => { if (state[i]! & STATE.MOVING) for (const x of steps(bodies[i]!.linVel, PACE)) w.signed(x); });
  yield* sliced(n, (i) => { if (state[i]! & STATE.SPINNING) for (const x of steps(bodies[i]!.angVel, PACE)) w.signed(x); });
}

/** Joints or springs: kinds, then which kind and which two bodies. */
function* writeLinks<T extends { bodyA: number; bodyB: number }>(w: Writer, links: readonly T[], write: (w: Writer, link: T) => void): Generator<void> {
  const kinds = new Table(), kind = new Uint32Array(links.length);
  yield* sliced(links.length, (i) => { kind[i] = kinds.add((k) => write(k, links[i]!)); });
  kinds.writeTo(w);
  w.count(links.length);
  yield* writeColumn(w, links.length, (i) => kind[i]!);
  yield* writeColumn(w, links.length, (i) => links[i]!.bodyA);
  yield* sliced(links.length, (i) => w.signed(links[i]!.bodyB - links[i]!.bodyA));
}

function* writeTets(w: Writer, scene: SceneDesc): Generator<void> {
  const { tets } = scene;
  const kinds = new Table(), kind = new Uint32Array(tets.length), corner = new Map<number, number>(), rest: Vec3[] = [];
  yield* sliced(tets.length, (i) => {
    const t = tets[i]!;
    kind[i] = kinds.add((k) => k.f32(t.mu, t.lambda, t.damping));
    t.bodies.forEach((b, k) => {
      if (corner.has(b)) return;
      corner.set(b, corner.size);
      rest.push(t.rest?.[k] ?? scene.bodies[b]!.pos);
    });
  });
  kinds.writeTo(w);
  const corners = [...corner.keys()];
  w.count(corners.length);
  yield* writeColumn(w, corners.length, (i) => corners[i]!);
  yield* sliced(rest.length, (i) => w.f32(...rest[i]!));
  w.count(tets.length);
  yield* writeColumn(w, tets.length, (i) => kind[i]!);
  yield* writeColumn(w, tets.length * 4, (i) => corner.get(tets[i >> 2]!.bodies[i & 3]!)!);
}

function* writeSurface(w: Writer, s: SurfaceDesc, material: (index: number) => number): Generator<void> {
  const { triangles, tearSprings, uvs, size, solid } = s;
  w.u8(
    (s.doubleSided ? SURFACE.TWO_SIDED : 0) | (tearSprings ? SURFACE.TEARS : 0) | (uvs ? SURFACE.MAPPED : 0) | (size ? SURFACE.SIZED : 0) | (solid ? SURFACE.SOLID : 0)
    | (solid?.self ? SURFACE.SELF : 0) | (s.air ? SURFACE.AIR : 0),
  );
  w.count(material(s.material));
  w.count(triangles.length / 3);
  yield* writeColumn(w, triangles.length, (i) => triangles[i]!);
  if (tearSprings) yield* writeColumn(w, tearSprings.length, (i) => (tearSprings[i] === NO_SPRING ? 0 : tearSprings[i]! + 1));
  if (uvs) yield* sliced(uvs.length, (i) => w.f32(uvs[i]!));
  if (size) w.f32(...size);
  if (solid) {
    w.f32(solid.radius, solid.friction);
    w.count(solid.family);
    w.f32(solid.stiffness ?? 0);
  }
}

/** Kinds, then which kind, which bodies and which springs. */
function* writeBends(w: Writer, bends: readonly BendDesc[]): Generator<void> {
  const kinds = new Table(), kind = new Uint32Array(bends.length);
  yield* sliced(bends.length, (i) => { kind[i] = kinds.add((k) => k.f32(...bends[i]!.weights, bends[i]!.stiffness, bends[i]!.damping)); });
  kinds.writeTo(w);
  w.count(bends.length);
  yield* writeColumn(w, bends.length, (i) => kind[i]!);
  for (const c of [0, 1, 2, 3]) yield* writeColumn(w, bends.length, (i) => bends[i]!.bodies[c]!);
  for (const c of [0, 1]) yield* writeColumn(w, bends.length, (i) => (bends[i]!.springs[c] === NO_SPRING ? 0 : bends[i]!.springs[c]! + 1));
}
const NO_SPRING = 0xffffffff;

function writeParams(w: Writer, params: Partial<SolverParams>): void {
  const all = { ...DEFAULT_PARAMS, ...params };
  const own = PARAMETERS.filter((key) => JSON.stringify(all[key]) !== JSON.stringify(DEFAULT_PARAMS[key]));
  w.count(own.length);
  for (const key of own) {
    const value = all[key];
    w.u8(PARAMETERS.indexOf(key));
    if (Array.isArray(value)) value.forEach((x) => w.f64(x));
    else w.f64(typeof value === 'number' ? value : value === true || value === 'vbd' ? 1 : 0);
  }
}

const hasWinches = (origin: Origin | null): origin is Origin & { springs: ArrayLike<number> } => (origin?.springs?.length ?? 0) > 0;

/** The world without its compression, in slices: every `yield` is a chance to do something else. */
export function* writeWorld({ title, scene, origin, still }: SavedWorld): Generator<void, Uint8Array<ArrayBuffer>> {
  const w = new Writer(), rest = new Writer(), materials = new Table();
  // Only materials that are in use get into the file, so the table is complete only after everything that uses them.
  const material = (index: number): number => materials.add((m) => writeMaterial(m, scene.materials[index]!));
  yield* writeBodies(rest, scene, material);
  yield* writeLinks(rest, scene.joints, writeJointKind);
  yield* writeLinks(rest, scene.springs, (k, s) => writeSpringKind(k, s, material));
  yield* sliced(scene.springs.length, (i) => rest.f32(scene.springs[i]!.rest));
  yield* writeTets(rest, scene);
  rest.count(scene.surfaces.length);
  for (const s of scene.surfaces) yield* writeSurface(rest, s, material);
  rest.count(origin ? 1 : 0);
  if (origin) {
    rest.text(origin.scene);
    const options = Object.entries(origin.options);
    rest.count(options.length);
    for (const [id, value] of options) { rest.text(id); rest.f64(value); }
    rest.count(origin.tick);
    yield* writeColumn(rest, origin.bodies.length, (i) => origin.bodies[i]! + 1);
    yield* writeColumn(rest, origin.joints.length, (i) => origin.joints[i]! + 1);
    rest.text(origin.memory.length <= MOST.memory / 4 ? origin.memory : '');
    // Bends come after it, and could not be told from it if it were left out.
    if (hasWinches(origin) || scene.bends?.length) yield* writeColumn(rest, scene.springs.length, (i) => (origin.springs?.[i] ?? -1) + 1);
  }
  // Nothing at all without them: the file is then the same as before there were any.
  if (scene.bends?.length) yield* writeBends(rest, scene.bends);

  const { camera } = scene;
  w.text(title.slice(0, 80));
  w.count(still ? 1 : 0);
  writeParams(w, scene.params);
  w.f32(...camera.target, camera.distance, camera.yaw, camera.pitch, camera.fov ?? 0);
  w.count((scene.follow ?? -1) + 1);
  w.count((scene.spawnHeadroom ?? -1) + 1);
  materials.writeTo(w);
  w.append(rest.take());
  return w.take();
}

// ---------------------------------------------------------------------------------------------------------------------- reading

const readSize = (r: Reader): number => r.f32(1e-5, FARTHEST, 'a size');
const readVec = (r: Reader, most: number, what: string): Vec3 => [r.f32(-most, most, what), r.f32(-most, most, what), r.f32(-most, most, what)];

function readRotation(r: Reader): Quat {
  const q: Quat = [r.f32(-1.01, 1.01, 'a rotation'), r.f32(-1.01, 1.01, 'a rotation'), r.f32(-1.01, 1.01, 'a rotation'), r.f32(-1.01, 1.01, 'a rotation')];
  const length = Math.hypot(...q);
  r.check(length > 0.99 && length < 1.01, 'a rotation has no unit length');
  return [q[0] / length, q[1] / length, q[2] / length, q[3] / length];
}

type Points = Extract<ColliderDesc['shape'], { type: 'hull' }>['points'];
/** The hulls read so far. What is the same in the file is one object in the scene. */
type Hulls = Map<string, Points>;

/** Around the centre of mass and along the principal axes, as placedHull makes them. A point that is no corner is dropped. */
function readHull(r: Reader, known: Hulls): Points {
  const count = r.u8();
  r.check(count >= 4 && count <= MOST_VERTICES, 'a hull with an impossible number of corners');
  const read = Array.from({ length: count }, () => readVec(r, FARTHEST, 'a corner of a hull')), key = read.join();
  let points = known.get(key);
  if (points) return points;
  if (known.size >= MOST.hulls) throw new WorldFormatError(`This world is too large: it has more than ${MOST.hulls.toLocaleString('en')} different hulls.`);
  points = read;
  let sound = false;
  try {
    // Rounding may turn a corner that hardly was one into none, and leaving it out may do so to the next.
    while (hullOf(points).vertices.length < points.length) points = hullOf(points).vertices;
    const { volume, centroid, tensor } = hullMass(hullOf(points)), trace = tensor[0] + tensor[4] + tensor[8];
    sound = volume > 1e-15 && Math.hypot(...centroid) < 1e-3 * hullRadius(points) && Math.abs(tensor[1]) + Math.abs(tensor[2]) + Math.abs(tensor[5]) < 1e-3 * trace;
  } catch { /* flat */ }
  r.check(sound, 'a hull that is none');
  known.set(key, points);
  return points;
}

function readShape(r: Reader, type: VisualShape['type'] | undefined, hulls: Hulls): VisualShape {
  switch (type) {
    case 'box': return { type, half: [readSize(r), readSize(r), readSize(r)] };
    case 'sphere': return { type, radius: readSize(r) };
    case 'capsule': case 'cylinder': return { type, radius: readSize(r), halfLength: readSize(r) };
    case 'torus': return { type, radius: readSize(r), tube: readSize(r) };
    case 'hull': return { type, points: readHull(r, hulls) };
    case 'plane': return { type };
    default: r.check(false, 'an unknown shape'); return { type: 'plane' };
  }
}

function readCollider(r: Reader, hulls: Hulls): Omit<ColliderDesc, 'body'> {
  const flags = r.u8();
  const type = SHAPES[(flags & COLLIDER.SHAPE) | ((flags >> COLLIDER.MORE_SHAPE) << 2)];
  r.check(type !== 'torus', 'a shape that cannot collide');
  const shape = readShape(r, type, hulls) as ColliderDesc['shape'];
  const pos: Vec3 = flags & COLLIDER.PLACED ? readVec(r, FARTHEST, 'the place of a collider') : [0, 0, 0];
  const rot: Quat = flags & COLLIDER.PLACED ? readRotation(r) : [0, 0, 0, 1];
  const frictionStatic = r.f32(0, 100, 'friction');
  const frictionDynamic = flags & COLLIDER.FRICTIONS ? r.f32(0, 100, 'friction') : frictionStatic;
  const [group, mask] = flags & COLLIDER.FILTER ? [r.u16(), r.u16()] : [1, 0xffff];
  return { shape, pos, rot, frictionStatic, frictionDynamic, group, mask, family: flags & COLLIDER.FAMILY ? r.count(2 ** 31, 'a family') : 0 };
}

interface Kind {
  body: Pick<BodyDesc, 'motion' | 'mass' | 'inertia' | 'gravityScale'>;
  colliders: Omit<ColliderDesc, 'body'>[];
  visuals: Omit<VisualDesc, 'body'>[];
}

function* readKind(r: Reader, materials: number, hulls: Hulls): Generator<void, Kind> {
  const flags = r.u8();
  const motion = MOTIONS[flags & BODY.MOTION] ?? 'static';
  r.check((flags & BODY.MOTION) < MOTIONS.length, 'an unknown kind of motion');
  const gravityScale = flags & BODY.GRAVITY ? r.f32(-100, 100, 'a gravity scale') : 1;
  const body: Kind['body'] = { motion, mass: 0, inertia: [0, 0, 0], gravityScale };
  const colliders: Kind['colliders'] = [];
  if (flags & BODY.SOLID) {
    const density = r.f32(1e-6, 1e9, 'a density');
    const collider = readCollider(r, hulls);
    colliders.push(collider);
    r.check(motion === 'dynamic' && collider.shape.type !== 'plane', 'a body without mass has a density');
    if (collider.shape.type !== 'plane') {
      const { volume, moments } = solidProperties(collider.shape);
      body.mass = density * volume;
      body.inertia = [density * moments[0], density * moments[1], density * moments[2]];
    }
  } else {
    if (motion === 'dynamic') {
      body.mass = r.f32(1e-12, 1e15, 'a mass');
      body.inertia = [r.f32(0, 1e25, 'an inertia'), r.f32(0, 1e25, 'an inertia'), r.f32(0, 1e25, 'an inertia')];
    }
    for (let n = r.length(MOST.colliders, 'colliders'); n > 0; n--) {
      colliders.push(readCollider(r, hulls));
      if (n % SLICE === 0 || hulls.size > 0) yield;
    }
  }
  const { mass, inertia: [a, b, c] } = body;
  // What is so small that its mass or inertia is no ordinary number any more would come out of the solver as NaN.
  r.check(motion !== 'dynamic' || (mass > 1e-12 && ((a === 0 && b === 0 && c === 0) || (a > 1e-25 && b > 1e-25 && c > 1e-25))), 'a body has no sound mass');
  r.check(motion === 'static' || colliders.every((x) => x.shape.type !== 'plane'), 'a plane moves');

  const visuals: Kind['visuals'] = [];
  if (flags & BODY.AS_IT_COLLIDES) for (const { shape, pos, rot } of colliders) visuals.push({ shape, pos, rot, material: r.count(materials - 1, 'a material') });
  else {
    for (let n = r.length(MOST.visuals, 'visible parts'); n > 0; n--) {
      const code = r.u8();
      const shape = readShape(r, SHAPES[code >> 1], hulls);
      const placed = (code & 1) === 1;
      visuals.push({ shape, pos: placed ? readVec(r, FARTHEST, 'the place of a visible part') : [0, 0, 0], rot: placed ? readRotation(r) : [0, 0, 0, 1], material: r.count(materials - 1, 'a material') });
      if (n % SLICE === 0 || hulls.size > 0) yield;
    }
  }
  return { body, colliders, visuals };
}

function* readTable<T>(r: Reader, most: number, what: string, read: () => T): Generator<void, T[]> {
  const out: T[] = [];
  yield* sliced(r.length(most, what), () => { out.push(read()); });
  return out;
}

/** Whole numbers from 0 to `max`, written by writeColumn. */
function* readColumn(r: Reader, n: number, max: number, what: string, set: (i: number, x: number) => void): Generator<void> {
  let x = 0;
  yield* sliced(n, (i) => {
    x += r.signed(max, what);
    r.check(x >= 0 && x <= max, `${what} is out of range`);
    set(i, x);
  });
}

type Parts = Pick<SceneDesc, 'bodies' | 'colliders' | 'visuals'>;

function* readBodies(r: Reader, materials: number): Generator<void, Parts> {
  const kinds: Kind[] = [], hulls: Hulls = new Map();
  for (let i = 0, count = r.length(MOST.bodies, 'kinds of bodies'); i < count; i++) {
    kinds.push(yield* readKind(r, materials, hulls));
    if (i % SLICE === SLICE - 1 || hulls.size > 0) yield;
  }
  const n = r.length(MOST.bodies, 'bodies');
  const bodies: BodyDesc[] = [], colliders: ColliderDesc[] = [], visuals: VisualDesc[] = [];
  yield* readColumn(r, n, kinds.length - 1, 'a kind of body', (body, k) => {
    const kind = kinds[k]!;
    bodies.push({ ...kind.body, pos: [0, 0, 0], rot: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0] });
    for (const c of kind.colliders) colliders.push({ ...c, body });
    for (const v of kind.visuals) visuals.push({ ...v, body });
    if (colliders.length > MOST.colliders || visuals.length > MOST.visuals) {
      throw new WorldFormatError(`This world is too large: its bodies consist of more than ${MOST.colliders.toLocaleString('en')} parts.`);
    }
  });
  const planes = colliders.reduce((sum, c) => sum + (c.shape.type === 'plane' ? 1 : 0), 0);
  if (planes > MOST.planes) throw new WorldFormatError(`This world cannot be opened: it has ${planes.toLocaleString('en')} grounds, and ${MOST.planes} is the most.`);
  const state = new Uint8Array(n);
  yield* sliced(n, (i) => { state[i] = r.u8(); });
  const most = Math.round(FARTHEST / PLACE), fastest = Math.round(FASTEST / PACE);
  for (const axis of [0, 1, 2] as const) {
    let x = 0;
    yield* sliced(n, (i) => {
      x += r.signed(2 * most, 'a place');
      r.check(Math.abs(x) <= most, 'a body is too far away');
      bodies[i]!.pos[axis] = x * PLACE;
    });
  }
  yield* sliced(n, (i) => {
    if (!(state[i]! & STATE.TURNED)) return;
    const small = [r.i16() * TURN, r.i16() * TURN, r.i16() * TURN], at = (state[i]! >> STATE.LARGEST) & 3;
    const left = 1 - small.reduce((sum, x) => sum + x * x, 0);
    r.check(left > 0.2, 'a rotation is impossible');
    small.splice(at, 0, Math.sqrt(left));
    bodies[i]!.rot = small as Quat;
  });
  const velocity = (): Vec3 => [r.signed(fastest, 'a velocity') * PACE, r.signed(fastest, 'a velocity') * PACE, r.signed(fastest, 'a velocity') * PACE];
  yield* sliced(n, (i) => { if (state[i]! & STATE.MOVING) bodies[i]!.linVel = velocity(); });
  yield* sliced(n, (i) => { if (state[i]! & STATE.SPINNING) bodies[i]!.angVel = velocity(); });
  return { bodies, colliders, visuals };
}

type JointKind = Omit<JointDesc, 'bodyA' | 'bodyB'>;
type SpringKind = Omit<SpringDesc, 'bodyA' | 'bodyB'>;

function readJointKind(r: Reader): JointKind {
  const flags = r.count(2 * JOINT.COLLIDE - 1, 'a joint');
  const has = (bit: number): boolean => (flags & bit) !== 0;
  const range = (most: number, what: string): [number, number] => {
    const lo = r.f32(-most, most, what);
    return [lo, r.f32(lo, most, what)];
  };
  const strength = (bit: number, what: string): number => (has(bit) ? r.f32(1e-9, BIG, what) : Infinity);
  const anchorA = readVec(r, FARTHEST, 'an anchor'), anchorB = readVec(r, FARTHEST, 'an anchor'), frameA = readRotation(r), frameB = readRotation(r);
  const travel = has(JOINT.TRAVEL) ? range(FARTHEST, 'a travel') : null;
  const type = ANGULAR[(flags >> JOINT.ANGULAR) & 3]!;
  let angular: AngularMode;
  if (type === 'hinge') {
    angular = { type };
    if (has(JOINT.LIMIT)) angular.limit = range(1e4, 'an angle');
    if (has(JOINT.MOTOR)) angular.motor = { speed: r.f32(-1e4, 1e4, 'a motor speed'), maxTorque: r.f32(1e-9, BIG, 'a motor torque') };
  } else if (type === 'cone') angular = { type, swing: r.f32(0, 10, 'an angle'), twist: range(1e4, 'an angle') };
  else angular = { type };
  return {
    anchorA, anchorB, frameA, frameB, angular, linear: [has(JOINT.X), has(JOINT.Y), has(JOINT.Z)], ...(travel && { sliderLimit: travel }),
    linearStiffness: strength(JOINT.SOFT, 'a stiffness'), angularStiffness: strength(JOINT.SOFT_TURN, 'a stiffness'),
    breakForce: strength(JOINT.FORCE, 'a strength'), breakTorque: strength(JOINT.TORQUE, 'a strength'), collide: has(JOINT.COLLIDE),
  };
}

function readSpringKind(r: Reader, materials: number): SpringKind {
  const flags = r.u8(), mode = SPRINGS[flags & SPRING.MODE] ?? 'rope';
  r.check((flags & SPRING.MODE) < SPRINGS.length, 'an unknown kind of spring');
  const stiffness = mode === 'spring' ? r.f32(1e-9, BIG, 'a stiffness') : Infinity;
  const damping = r.f32(0, BIG, 'a damping'), radius = r.f32(0, FARTHEST, 'a radius');
  const breakForce = flags & SPRING.BREAKS ? r.f32(1e-9, BIG, 'a strength') : Infinity;
  const anchors = flags & SPRING.OFF_CENTRE ? [readVec(r, FARTHEST, 'an anchor'), readVec(r, FARTHEST, 'an anchor')] : [];
  return {
    mode, stiffness, ...(flags & SPRING.FIRM && { firm: true }), damping, radius, breakForce, anchorA: anchors[0] ?? [0, 0, 0], anchorB: anchors[1] ?? [0, 0, 0], rest: 0,
    material: radius > 0 ? r.count(materials - 1, 'a material') : 0,
  };
}

function* readLinks<K extends object>(r: Reader, bodies: readonly BodyDesc[], most: number, what: string, readKind_: () => K): Generator<void, (K & { bodyA: number; bodyB: number })[]> {
  const kinds = yield* readTable(r, most, `kinds of ${what}`, readKind_);
  const links: (K & { bodyA: number; bodyB: number })[] = [];
  const n = r.length(most, what);
  yield* readColumn(r, n, kinds.length - 1, `a kind of ${what}`, (_, k) => { links.push({ ...kinds[k]!, bodyA: 0, bodyB: 0 }); });
  yield* readColumn(r, n, bodies.length - 1, 'a body', (i, body) => { links[i]!.bodyA = body; });
  yield* sliced(n, (i) => {
    const link = links[i]!;
    link.bodyB = link.bodyA + r.signed(bodies.length, 'a body');
    const a = bodies[link.bodyA], b = bodies[link.bodyB];
    r.check(a !== undefined && b !== undefined && a !== b && (a.motion === 'dynamic' || b.motion === 'dynamic'), `one of the ${what} joins nothing`);
  });
  return links;
}

const isParticle = (b: BodyDesc | undefined): boolean => b?.motion === 'dynamic' && b.inertia[0] === 0;

function* readTets(r: Reader, bodies: readonly BodyDesc[]): Generator<void, TetDesc[]> {
  const kinds = yield* readTable(r, MOST.tets, 'kinds of tetrahedra', () => ({ mu: r.f32(1e-6, 1e15, 'a stiffness'), lambda: r.f32(1e-6, 1e15, 'a stiffness'), damping: r.f32(0, 1e6, 'a damping') }));
  const corners: number[] = [], rest: Vec3[] = [];
  const count = r.length(MOST.bodies, 'corners of tetrahedra');
  yield* readColumn(r, count, bodies.length - 1, 'a corner', (_, body) => {
    // Corners may also be nailed down.
    r.check(isParticle(bodies[body]) || bodies[body]?.motion !== 'dynamic', 'a corner is not a point');
    corners.push(body);
  });
  yield* sliced(count, () => { rest.push(readVec(r, 2 * FARTHEST, 'a corner')); });
  const n = r.length(MOST.tets, 'tetrahedra'), tets: TetDesc[] = [];
  yield* readColumn(r, n, kinds.length - 1, 'a kind of tetrahedron', (_, k) => { tets.push({ ...kinds[k]!, bodies: [0, 0, 0, 0] }); });
  const at: number[] = [];
  yield* readColumn(r, 4 * n, count - 1, 'a corner', (i, corner) => {
    at.push(corner);
    if (at.length < 4) return;
    const [a, b, c, d] = at.splice(0) as [number, number, number, number], tet = tets[i >> 2]!;
    tet.bodies = [corners[a]!, corners[b]!, corners[c]!, corners[d]!];
    tet.rest = [rest[a]!, rest[b]!, rest[c]!, rest[d]!];
    r.check(new Set(tet.bodies).size === 4, 'a tetrahedron is flat');
  });
  return tets;
}

function* readSurface(r: Reader, bodies: readonly BodyDesc[], springs: number, materials: number, room: number): Generator<void, SurfaceDesc> {
  const flags = r.u8(), material = r.count(materials - 1, 'a material');
  const n = 3 * r.length(room, 'triangles');
  // Every corner takes at least a byte, and more with what else belongs to it.
  r.check(n * (1 + (flags & SURFACE.TEARS ? 1 : 0) + (flags & SURFACE.MAPPED ? 8 : 0)) <= r.left, 'there is no room for the triangles');
  const surface: SurfaceDesc = { triangles: new Uint32Array(n), material, doubleSided: (flags & SURFACE.TWO_SIDED) !== 0 };
  // Neither the air nor another body can push at a triangle whose corners could turn.
  const points = (flags & (SURFACE.AIR | SURFACE.SOLID)) !== 0;
  yield* readColumn(r, n, bodies.length - 1, 'a corner', (i, body) => {
    r.check(!points || bodies[body]!.motion !== 'dynamic' || isParticle(bodies[body]), 'a corner is not a point');
    surface.triangles[i] = body;
  });
  if (flags & SURFACE.TEARS) {
    const tears = surface.tearSprings = new Uint32Array(n);
    yield* readColumn(r, n, springs, 'a spring', (i, x) => { tears[i] = x === 0 ? NO_SPRING : x - 1; });
  }
  if (flags & SURFACE.MAPPED) {
    const uvs = surface.uvs = new Float32Array(2 * n);
    yield* sliced(2 * n, (i) => { uvs[i] = r.f32(-1e6, 1e6, 'a texture coordinate'); });
  }
  if (flags & SURFACE.SIZED) surface.size = [readSize(r), readSize(r)];
  if (flags & SURFACE.SOLID) {
    const self = (flags & SURFACE.SELF) !== 0;
    r.check(!self || (surface.size !== undefined && surface.uvs !== undefined), 'a surface that touches itself has no measure');
    surface.solid = { radius: readSize(r), friction: r.f32(0, 100, 'friction'), family: r.count(2 ** 31, 'a family'), self, stiffness: r.f32(0, 1e9, 'a stiffness') };
  }
  if (flags & SURFACE.AIR) surface.air = true;
  return surface;
}

function* readBends(r: Reader, bodies: readonly BodyDesc[], springs: number): Generator<void, BendDesc[]> {
  const kinds = yield* readTable(r, MOST.bends, 'kinds of bend elements', () => {
    const weight = (): number => r.f32(-1e3, 1e3, 'a weight'), weights: BendDesc['weights'] = [weight(), weight(), weight(), weight()];
    r.check(Math.abs(weights.reduce((sum, w) => sum + w, 0)) <= 1e-6 * Math.hypot(...weights), 'the weights of a bend element do not add up');
    return { weights, stiffness: r.f32(1e-20, 1e15, 'a stiffness'), damping: r.f32(0, 1e6, 'a damping') };
  });
  const n = r.length(MOST.bends, 'bend elements'), bends: BendDesc[] = [];
  r.check(n > 0, 'there is something after the end');
  yield* readColumn(r, n, kinds.length - 1, 'a kind of bend element', (_, k) => { bends.push({ ...kinds[k]!, bodies: [0, 0, 0, 0], springs: [NO_SPRING, NO_SPRING] }); });
  for (const c of [0, 1, 2, 3]) {
    yield* readColumn(r, n, bodies.length - 1, 'a corner', (i, body) => {
      r.check(isParticle(bodies[body]) || bodies[body]!.motion !== 'dynamic', 'a corner is not a point');
      bends[i]!.bodies[c] = body;
    });
  }
  for (const c of [0, 1]) yield* readColumn(r, n, springs, 'a spring', (i, x) => { bends[i]!.springs[c] = x === 0 ? NO_SPRING : x - 1; });
  yield* sliced(n, (i) => {
    const members = bends[i]!.bodies.filter((_, c) => bends[i]!.weights[c] !== 0);
    r.check(new Set(members).size === members.length, 'a bend element repeats a corner');
  });
  return bends;
}

function readParams(r: Reader): Partial<SolverParams> {
  const params: Partial<SolverParams> = {};
  for (let n = r.count(PARAMETERS.length, 'a parameter'); n > 0; n--) {
    const key = r.entry(PARAMETERS, 'a parameter');
    switch (key) {
      case 'gravity': {
        const axis = (): number => r.f64(-MOST_GRAVITY, MOST_GRAVITY, 'gravity');
        params.gravity = [axis(), axis(), axis()];
        break;
      }
      case 'wind': {
        const axis = (): number => r.f64(-MOST_WIND, MOST_WIND, 'the wind');
        params.wind = [axis(), axis(), axis()];
        break;
      }
      case 'method': params.method = r.f64(0, 1, key) === 1 ? 'vbd' : 'avbd'; break;
      case 'stiffnessRescaling': case 'postStabilize': params[key] = r.f64(0, 1, key) === 1; break;
      default: {
        const [lo, hi] = PARAM_LIMITS[key], value = r.f64(lo, hi, key);
        params[key] = key === 'substeps' || key === 'iterations' ? Math.round(value) : value;
      }
    }
  }
  return params;
}

function readCamera(r: Reader): CameraDesc {
  const target = readVec(r, 2 * FARTHEST, 'the camera');
  const camera: CameraDesc = { target, distance: r.f32(1e-3, 1e5, 'the camera'), yaw: r.f32(-1e4, 1e4, 'the camera'), pitch: r.f32(-2, 2, 'the camera') };
  const fov = r.f32(0, 3, 'the camera');
  if (fov > 0) camera.fov = Math.max(0.05, fov);
  return camera;
}

function readMaterial(r: Reader): MaterialDesc {
  const color: Vec3 = [r.u8() / 255, r.u8() / 255, r.u8() / 255], roughness = r.u8() / 255, metalness = r.u8() / 255, emissive = r.f32(0, 1000, 'a glow');
  const code = r.count(SHEER + 5, 'a pattern'), pattern = code % SHEER as NonNullable<MaterialDesc['pattern']>;
  r.check(pattern <= 5, 'an unknown pattern');
  return { color, roughness, metalness, emissive, pattern, ...(code >= SHEER && { sheer: r.u8() / 255 }) };
}

/** The reverse of writeWorld. */
export function* readWorld(content: Uint8Array): Generator<void, SavedWorld> {
  const r = new Reader(content);
  const title = r.text(4 * MOST.title, 'the title').replace(/\p{C}/gu, '').slice(0, 80);
  const still = r.count(1, 'the clock') === 1;
  const params = readParams(r), camera = readCamera(r), follow = r.count(MOST.bodies, 'the body the camera follows') - 1, spare = r.count(MOST.spare, 'spare room') - 1;
  const materials = yield* readTable(r, MOST.materials, 'materials', () => readMaterial(r));
  const { bodies, colliders, visuals } = yield* readBodies(r, materials.length);
  r.check(follow < bodies.length, 'the body the camera follows is missing');
  const joints: JointDesc[] = yield* readLinks(r, bodies, MOST.joints, 'joints', () => readJointKind(r));
  yield* sliced(joints.length, (i) => {
    const j = joints[i]!;
    r.check(j.angular.type === 'free' || !(isParticle(bodies[j.bodyA]) || isParticle(bodies[j.bodyB])), 'a joint turns a point');
  });
  const springs: SpringDesc[] = yield* readLinks(r, bodies, MOST.springs, 'springs', () => readSpringKind(r, materials.length));
  yield* sliced(springs.length, (i) => { springs[i]!.rest = r.f32(0, 4 * FARTHEST, 'the length of a spring'); });
  const tets = yield* readTets(r, bodies);
  const surfaces: SurfaceDesc[] = [];
  let room: number = MOST.triangles;
  for (let n = r.length(MOST.surfaces, 'surfaces'); n > 0; n--) {
    const surface = yield* readSurface(r, bodies, springs.length, materials.length, room);
    room -= surface.triangles.length / 3;
    surfaces.push(surface);
  }
  let origin: Origin | null = null;
  if (r.count(1, 'the origin') === 1) {
    const scene = r.text(MOST.title, 'the origin'), options: Record<string, number> = {};
    for (let n = r.count(64, 'an option'); n > 0; n--) {
      const id = r.text(MOST.title, 'an option');
      Object.defineProperty(options, id, { value: r.f64(-1e12, 1e12, 'an option'), enumerable: true, configurable: true, writable: true });
    }
    const tick = r.count(2 ** 40, 'the time');
    const whose = { bodies: new Int32Array(bodies.length), joints: new Int32Array(joints.length) };
    yield* readColumn(r, bodies.length, MOST.bodies, 'a body', (i, x) => { whose.bodies[i] = x - 1; });
    yield* readColumn(r, joints.length, MOST.joints, 'a joint', (i, x) => { whose.joints[i] = x - 1; });
    origin = { scene, options, tick, ...whose, memory: r.text(MOST.memory, 'what the script had noted') };
    if (r.left > 0) {
      const whoseSprings = new Int32Array(springs.length);
      yield* readColumn(r, springs.length, MOST.springs, 'a spring', (i, x) => { whoseSprings[i] = x - 1; });
      if (r.left === 0 || whoseSprings.some((i) => i >= 0)) origin.springs = whoseSprings;
    }
  }
  const bends = r.left > 0 ? yield* readBends(r, bodies, springs.length) : null;
  r.check(r.left === 0, 'there is something after the end');
  const scene: SceneDesc = { bodies, colliders, visuals, materials, joints, springs, tets, surfaces, camera, params };
  if (bends) scene.bends = bends;
  if (follow >= 0) scene.follow = follow;
  if (spare >= 0) scene.spawnHeadroom = spare;
  return { title, scene, origin, still };
}

// ------------------------------------------------------------------------------------------------------------------ the envelope

/** Milliseconds of work at a time. Longer than this and frames of a running simulation would come late. */
const PATIENCE = 4;

/** Runs a job in short slices, so that a running simulation does not notice it. */
export async function inSlices<T>(job: Generator<void, T>): Promise<T> {
  const { port1, port2 } = new MessageChannel();
  try {
    for (;;) {
      const end = performance.now() + PATIENCE;
      do {
        const step = job.next();
        if (step.done) return step.value;
      } while (performance.now() < end);
      // Unlike a timer, a message is not held back when the page is in the background.
      await new Promise((resolve) => { port1.onmessage = resolve; port2.postMessage(null); });
    }
  } finally {
    port1.close();
  }
}

/** The first in which everything about this world can be said: 2 has springs that a script may turn, 3 has cloth that is solid, bends and feels the air, 4 has cylinders and hulls that collide. */
function versionOf({ scene: { bends, colliders, visuals, springs, surfaces, materials, params }, origin }: SavedWorld): number {
  if (colliders.some(({ shape }) => shape.type === 'cylinder' || shape.type === 'hull') || visuals.some(({ shape }) => shape.type === 'hull')) return 4;
  const later = (bends?.length ?? 0) > 0 || springs.some((s) => s.firm) || surfaces.some((s) => s.size || s.solid || s.air) || materials.some((m) => m.sheer !== undefined)
    || params.wind?.some((v) => v !== 0) || (params.airDensity ?? DEFAULT_PARAMS.airDensity) !== DEFAULT_PARAMS.airDensity;
  return later ? 3 : hasWinches(origin) ? 2 : 1;
}

export async function encodeWorld(world: SavedWorld): Promise<Uint8Array<ArrayBuffer>> {
  const content = await inSlices(writeWorld(world));
  const packed = await new Response(new Blob([content]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
  const out = new Uint8Array(MAGIC.length + 1 + packed.byteLength);
  out.set([...MAGIC, versionOf(world)]);
  out.set(new Uint8Array(packed), MAGIC.length + 1);
  return out;
}

/** Throws a WorldFormatError if this is not a world, or not a sound one. */
export async function decodeWorld(file: Uint8Array<ArrayBuffer>): Promise<SavedWorld> {
  const version = file[MAGIC.length];
  if (MAGIC.some((byte, i) => file[i] !== byte) || version === undefined) throw new WorldFormatError('This is not a world of the AVBD Sandbox.');
  if (version > VERSION) throw new WorldFormatError('This world was saved by a newer version of this page. Reload the page and try again.');
  if (file.length > MOST.file) throw new WorldFormatError('This file is too large to be opened.');
  return inSlices(readWorld(await unpack(file.subarray(MAGIC.length + 1))));
}

/** Stops as soon as there is more than there can be, so that a small file cannot fill the memory. */
async function unpack(packed: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  for (;;) {
    let step: ReadableStreamReadResult<Uint8Array>;
    try {
      step = await reader.read();
    } catch (cause) {
      // Its checksum does not match, or it breaks off.
      throw new WorldFormatError('This world is damaged and cannot be opened.', { cause });
    }
    if (step.done) break;
    size += step.value.length;
    if (size > MOST.content) {
      void reader.cancel();
      throw new WorldFormatError('This file is too large to be opened.');
    }
    chunks.push(step.value);
  }
  const content = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    content.set(c, at);
    at += c.length;
  }
  return content;
}

/** A file as text that can stand in a link: base64 in the alphabet for addresses. */
export function toLinkText(file: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < file.length; i += 8192) binary += String.fromCharCode(...file.subarray(i, i + 8192));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function fromLinkText(text: string): Uint8Array<ArrayBuffer> {
  try {
    return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  } catch {
    throw new WorldFormatError('This link is incomplete. Some programs cut off long links; ask for the file instead.');
  }
}
