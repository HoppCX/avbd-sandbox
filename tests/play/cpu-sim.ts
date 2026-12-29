// The reference solver behind the interface that the tools see, so that an exercise can be played in Node exactly as in the browser: with the tools,
// the camera and the referee of the application. Only the graphics card is replaced.
import * as quat from '../../src/math/quat.ts';
import { hullOf } from '../../src/math/hull.ts';
import * as v3 from '../../src/math/vec.ts';
import { CpuWorld } from '../../src/cpu/world.ts';
import { solidProperties } from '../../src/scene/builder.ts';
import { watchedBodies } from '../../src/scene/shots.ts';
import type { BodyDesc, ColliderDesc, Quat, SceneDesc, SolverParams, SpawnSpec, Vec3 } from '../../src/scene/types.ts';
import type { FieldEvent, Held, LinkKind, Mark, Part, PickHit, SimStats } from '../../src/sim/types.ts';

/** Bodies that wait far away until somebody throws them. */
const PARKED = 12;
const FAR = 5000;
/** The spring of the hand, as in src/gpu/world.ts. */
const GRAB = 2 * Math.PI * 5;

interface Links { a: number; b: number }

export class CpuSim {
  cpu: CpuWorld;
  tick = 0;
  watched = new Map<number, Vec3>();
  held: Held | null = null;
  brokenJoints = 0;
  readonly past: { mark(): Mark };
  private readonly parked: number[] = [];
  private grabbed: { body: number; local: Vec3; target: Vec3; mass: number } | null = null;
  private solids: ColliderDesc[];

  constructor(readonly scene: SceneDesc, params: Partial<SolverParams> = {}) {
    for (let i = 0; i < PARKED; i++) {
      scene.bodies.push({ pos: [FAR + 50 * i, FAR, 0], rot: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], motion: 'dynamic', mass: 1, inertia: [1, 1, 1], gravityScale: 0 });
      this.parked.push(scene.bodies.length - 1);
      scene.colliders.push({ body: scene.bodies.length - 1, shape: { type: 'sphere', radius: 0.1 }, pos: [0, 0, 0], rot: [0, 0, 0, 1], frictionStatic: 0.5, frictionDynamic: 0.5, group: 1, mask: 0xffff, family: 0 });
    }
    // The hand of the visitor is made of the very same material on both sides.
    this.cpu = new CpuWorld(scene, params, { order: 'color' });
    this.solids = scene.colliders.filter((c) => c.shape.type !== 'plane');
    this.past = { mark: () => ({ tick: this.tick }) };
    this.see();
  }

  get params(): Readonly<SolverParams> { return this.cpu.params; }
  get progress(): number { return 1; }
  get stats(): SimStats {
    return { tick: this.tick, bodies: 0, manifolds: 0, contacts: 0, pairs: 0, colors: 0, jacobiBodies: 0, overflow: false, maxPenetration: 0, maxJointError: 0, meanJointError: 0, kineticEnergy: 0, brokenJoints: this.brokenJoints, gpu: null };
  }
  setParams(patch: Partial<SolverParams>): void { this.cpu.setParams(patch); }

  pos(body: number): Vec3 { return this.cpu.bodies.position(body); }
  rot(body: number): Quat { return Array.from(this.cpu.bodies.q.subarray(4 * body, 4 * body + 4)) as Quat; }
  private dynamic(body: number): boolean { return this.scene.bodies[body]!.motion === 'dynamic'; }

  step(): void {
    this.cpu.step();
    this.tick++;
    if (this.tick % 2 === 0) this.see();
  }

  private see(): void {
    for (const body of watchedBodies(this.scene)) this.watched.set(body, this.pos(body));
    this.brokenJoints = this.scene.joints.filter((_, i) => this.cpu.isJointBroken(i)).length + this.scene.springs.filter((_, i) => this.cpu.isSpringBroken(i)).length;
    if (this.grabbed) {
      const { body, local, target, mass } = this.grabbed, rotation = this.rot(body), point = v3.add(this.pos(body), quat.rotate(rotation, local));
      const most = Math.max(400 * this.scene.bodies[body]!.mass, 40 * mass), force = Math.min(most, mass * GRAB * GRAB * v3.distance(point, target));
      this.held = { body, mass, rotation, point, force, strain: force / most };
    }
  }

  // ---------------------------------------------------------------------------------------------------------------------- picking

  pick(origin: Vec3, direction: Vec3, except = -1): Promise<PickHit | null> {
    let best: PickHit | null = null;
    const consider = (body: number, collider: number, t: number, normal: Vec3): void => {
      if (!(t > 0) || (best && best.distance <= t)) return;
      const point = v3.addScaled(origin, direction, t), rotation = this.rot(body);
      best = { body, collider, point, normal, distance: t, local: quat.rotateInv(rotation, v3.sub(point, this.pos(body))), dynamic: this.dynamic(body), rotation };
    };
    let solid = -1;
    for (const c of this.scene.colliders) {
      if (c.shape.type !== 'plane') solid++;
      if (c.body === except) continue;
      const rot = quat.mul(this.rot(c.body), c.rot), at = v3.add(this.pos(c.body), quat.rotate(this.rot(c.body), c.pos));
      const o = quat.rotateInv(rot, v3.sub(origin, at)), d = quat.rotateInv(rot, direction), hit = cast(c, o, d);
      if (hit) consider(c.body, c.shape.type === 'plane' ? -1 : solid, hit.t, quat.rotate(rot, hit.normal));
    }
    return Promise.resolve(best);
  }

  part(collider: number): Part | null {
    const solid = this.solids[collider];
    if (!solid) return null;
    return { collider: solid, body: this.scene.bodies[solid.body]!, material: { color: [1, 1, 1] }, alone: this.solids.filter((c) => c.body === solid.body).length === 1, added: false };
  }

  // -------------------------------------------------------------------------------------------------------------------- the hand

  grab(body: number, local: Vec3, target: Vec3): void {
    const mass = Math.min(this.assembly(body).reduce((sum, i) => sum + this.scene.bodies[i]!.mass, 0), 2000 * this.scene.bodies[body]!.mass);
    this.grabbed = { body, local, target, mass };
    this.cpu.grab(body, local, target);
    Object.assign(this.cpu['grabbed']!, { stiffness: mass * GRAB * GRAB, damping: 2 * mass * GRAB, maxForce: Math.max(400 * this.scene.bodies[body]!.mass, 40 * mass) });
  }
  moveGrab(target: Vec3): void {
    if (this.grabbed) this.grabbed.target = target;
    this.cpu.moveGrab(target);
  }
  releaseGrab(): void {
    this.grabbed = this.held = null;
    this.cpu.releaseGrab();
  }

  spawn({ shape, pos, linVel = [0, 0, 0], density = 1000, friction = 0.6 }: SpawnSpec): number {
    const body = this.parked.shift();
    if (body === undefined || shape.type !== 'sphere') throw new Error('only so many balls can be thrown here');
    const { bodies } = this.cpu, { volume, moments } = solidProperties(shape), mass = density * volume;
    const collider = this.scene.colliders.find((c) => c.body === body)!;
    // The solver keeps the masses of its own, and looks up sizes and friction in the scene.
    Object.assign(collider, { shape, frictionStatic: friction, frictionDynamic: friction });
    this.scene.bodies[body] = { ...this.scene.bodies[body]!, pos, linVel, mass, inertia: v3.scale(moments, density), gravityScale: 1 };
    bodies.x.set(pos, 3 * body);
    bodies.v.set(linVel, 3 * body);
    this.rebuild();
    return body;
  }

  /** Breaks what crosses the triangle, as src/gpu/wgsl/link_edit.wgsl does. */
  cut(a: Vec3, b: Vec3, c: Vec3): void {
    const { joints, springs } = this.scene;
    const end = (body: number, anchor: Vec3): Vec3 => v3.add(this.pos(body), quat.rotate(this.rot(body), anchor));
    joints.forEach((j, i) => { if (crosses(this.pos(j.bodyA), end(j.bodyA, j.anchorA), a, b, c) || crosses(end(j.bodyB, j.anchorB), this.pos(j.bodyB), a, b, c)) this.cpu['joints'][i]!.broken = true; });
    springs.forEach((s, i) => { if (crosses(end(s.bodyA, s.anchorA), end(s.bodyB, s.anchorB), a, b, c)) this.cpu['springs'][i]!.broken = true; });
  }

  // -------------------------------------------------------------------------------------------------------------------- building

  link(a: PickHit, b: PickHit | null, kind: LinkKind): number {
    if (kind !== 'rope') throw new Error(`the rig ties ropes only, no ${kind}`);
    let end = b;
    if (!end || end.body < 0) {
      const anchor = this.scene.bodies.push({ pos: [0, 0, 0], rot: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], motion: 'static', mass: 0, inertia: [0, 0, 0], gravityScale: 1 }) - 1;
      end = { ...a, body: anchor, local: b?.point ?? a.point, point: b?.point ?? a.point };
    }
    if (end.body === a.body || (!this.dynamic(a.body) && !this.dynamic(end.body))) return -1;
    this.scene.springs.push({
      bodyA: a.body, bodyB: end.body, anchorA: a.local, anchorB: end.local, rest: v3.distance(a.point, end.point), mode: 'rope', stiffness: Infinity, damping: 0, breakForce: Infinity, radius: 0.018, material: 0,
    });
    this.rebuild();
    return this.scene.springs.length - 1;
  }

  move(body: number, pos: Vec3, rot: Quat): Promise<void> {
    const from = this.pos(body), turn = quat.mul(rot, quat.conj(this.rot(body))), { bodies } = this.cpu;
    for (const i of this.assembly(body)) {
      bodies.x.set(v3.add(pos, quat.rotate(turn, v3.sub(this.pos(i), from))), 3 * i);
      bodies.q.set(quat.normalize(quat.mul(turn, this.rot(i))), 4 * i);
      bodies.v.fill(0, 3 * i, 3 * i + 3);
      bodies.w.fill(0, 3 * i, 3 * i + 3);
    }
    this.rebuild();
    return Promise.resolve();
  }

  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void { this.cpu.setBodyVelocity(body, linVel, angVel); }
  setMotorSpeed(joint: number, speed: number): void { this.cpu.setMotorSpeed(joint, speed); }
  field(_event: FieldEvent): void { throw new Error('there is no wind in the rig'); }
  remove(_body: number): void { throw new Error('nothing can be removed in the rig'); }

  /** All dynamic bodies that hang together with this one. */
  private assembly(body: number): number[] {
    const found = new Set([body]), links: Links[] = [
      ...this.scene.joints.flatMap((j, i) => (this.cpu.isJointBroken(i) ? [] : [{ a: j.bodyA, b: j.bodyB }])), ...this.scene.springs.flatMap((s, i) => (this.cpu.isSpringBroken(i) ? [] : [{ a: s.bodyA, b: s.bodyB }])),
    ];
    for (const i of found) for (const { a, b } of links) for (const [p, q] of [[a, b], [b, a]] as const) if (p === i && this.dynamic(q)) found.add(q);
    return [...found];
  }

  /** The same state in a new solver, for changes that the reference solver cannot make while it runs. It has to find its multipliers again. */
  private rebuild(): void {
    const old = this.cpu, { x, q, v, w } = old.bodies;
    const vector = (from: ArrayLike<number>, i: number): Vec3 => [from[3 * i]!, from[3 * i + 1]!, from[3 * i + 2]!];
    const bodies = this.scene.bodies.map((b, i): BodyDesc => (i < old.bodies.count ? { ...b, pos: vector(x, i), rot: [q[4 * i]!, q[4 * i + 1]!, q[4 * i + 2]!, q[4 * i + 3]!], linVel: vector(v, i), angVel: vector(w, i) } : b));
    this.cpu = new CpuWorld({ ...this.scene, bodies }, old.params, { order: 'color' });
    old['joints'].forEach((j, i) => { this.cpu['joints'][i]!.broken = j.broken; });
    old['springs'].forEach((s, i) => { this.cpu['springs'][i]!.broken = s.broken; });
    if (this.grabbed) this.grab(this.grabbed.body, this.grabbed.local, this.grabbed.target);
  }
}

/** The planes around a hull, or around a prism that is close enough to a cylinder for a pointer. */
function sidesOf(shape: Extract<ColliderDesc['shape'], { type: 'hull' | 'cylinder' }>): readonly { normal: Vec3; offset: number }[] {
  if (shape.type === 'hull') return hullOf(shape.points).faces;
  const { radius, halfLength } = shape, around = Array.from({ length: 48 }, (_, i) => { const a = (i * Math.PI) / 24; return { normal: [Math.cos(a), 0, Math.sin(a)] as Vec3, offset: radius }; });
  return [...around, { normal: [0, 1, 0], offset: halfLength }, { normal: [0, -1, 0], offset: halfLength }];
}

/** Distance along a ray in the frame of a collider, and the normal there. */
function cast({ shape }: ColliderDesc, o: Vec3, d: Vec3): { t: number; normal: Vec3 } | null {
  if (shape.type === 'plane') return d[1] < 0 && o[1] > 0 ? { t: -o[1] / d[1], normal: [0, 1, 0] } : null;
  if (shape.type === 'box') {
    let near = -Infinity, far = Infinity, axis = 0;
    for (let i = 0; i < 3; i++) {
      const h = shape.half[i]!, a = (-h - o[i]!) / d[i]!, b = (h - o[i]!) / d[i]!, lo = Math.min(a, b);
      if (lo > near) [near, axis] = [lo, i];
      far = Math.min(far, Math.max(a, b));
    }
    if (!(near < far) || near < 0) return null;
    const normal: Vec3 = [0, 0, 0];
    normal[axis] = d[axis]! > 0 ? -1 : 1;
    return { t: near, normal };
  }
  if (shape.type === 'hull' || shape.type === 'cylinder') {
    let enter = -Infinity, leave = Infinity, normal: Vec3 = [0, 0, 0];
    for (const side of sidesOf(shape)) {
      const gap = side.offset - v3.dot(side.normal, o), speed = v3.dot(side.normal, d);
      if (Math.abs(speed) < 1e-12) { if (gap < 0) return null; continue; }
      if (speed > 0) leave = Math.min(leave, gap / speed);
      else if (gap / speed > enter) { enter = gap / speed; normal = side.normal; }
    }
    return enter < 0 || enter > leave ? null : { t: enter, normal };
  }
  // A capsule is met where the nearest point of its axis is a radius away: spheres along it are close enough for a pointer.
  const r = shape.radius, half = shape.type === 'capsule' ? shape.halfLength : 0, steps = half > 0 ? 1 + 2 * Math.ceil((4 * half) / r) : 1;
  let best: { t: number; normal: Vec3 } | null = null;
  for (let k = 0; k < steps; k++) {
    const centre: Vec3 = [0, steps === 1 ? 0 : -half + (2 * half * k) / (steps - 1), 0], m = v3.sub(o, centre), b = v3.dot(m, d), q = b * b - v3.dot(m, m) + r * r;
    if (q < 0) continue;
    const t = -b - Math.sqrt(q);
    if (t > 0 && (!best || t < best.t)) best = { t, normal: v3.scale(v3.sub(v3.addScaled(o, d, t), centre), 1 / r) };
  }
  return best;
}

function crosses(p: Vec3, q: Vec3, a: Vec3, b: Vec3, c: Vec3): boolean {
  const u = v3.sub(b, a), v = v3.sub(c, a), n = v3.cross(u, v), d = v3.sub(q, p), steep = v3.dot(n, d);
  if (Math.abs(steep) < 1e-12) return false;
  const t = v3.dot(n, v3.sub(a, p)) / steep;
  if (t < 0 || t > 1) return false;
  const w = v3.sub(v3.addScaled(p, d, t), a), nn = v3.dot(n, n), s = v3.dot(v3.cross(w, v), n) / nn, r = v3.dot(v3.cross(u, w), n) / nn;
  return s >= 0 && r >= 0 && s + r <= 1;
}
