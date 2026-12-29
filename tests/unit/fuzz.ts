// Plays random scenes the way visitors do: things thrown, dropped into each other, dragged about by force, gravity turned over. A case is plain
// data, so that a failure can be shrunk to the few bodies and actions it needs and kept as a test.
import { CpuWorld, type CpuWorldOptions } from '../../src/cpu/world.ts';
import * as Q from '../../src/math/quat.ts';
import { createRng, type Rng } from '../../src/math/rng.ts';
import type { JointDesc, Quat, SceneDesc, SolverParams, Vec3 } from '../../src/scene/types.ts';
import { addBody, addCollider, addGround, addJoint, addSpring, boxInertia, emptyScene } from './avbd-scenes.ts';

export interface FuzzBody {
  shape: 'box' | 'sphere' | 'capsule' | 'particle';
  /** Half extents; radius first for round shapes, then the half length. */
  size: Vec3;
  density: number;
  pos: Vec3;
  rot?: Quat;
  vel?: Vec3;
  spin?: Vec3;
  fixed?: boolean;
  /** Tick at which it enters the world, as if thrown or spawned by hand. */
  born?: number;
}

export interface FuzzLink {
  /** -1 is the world. */
  a: number;
  b: number;
  at: Vec3;
  kind: 'ball' | 'weld' | 'hinge' | 'rope' | 'spring';
  strength?: number;
}

export type FuzzAction =
  | { tick: number; do: 'grab'; body: number; local: Vec3; to: Vec3 }
  | { tick: number; do: 'drag'; to: Vec3 }
  | { tick: number; do: 'release' }
  | { tick: number; do: 'params'; patch: Partial<SolverParams> }
  | { tick: number; do: 'blast'; at: Vec3; radius: number; strength: number };

export interface FuzzCase {
  bodies: FuzzBody[];
  links: FuzzLink[];
  params: Partial<SolverParams>;
  actions: FuzzAction[];
  ticks: number;
}

export interface FuzzReport {
  finite: boolean;
  /** Largest energy gained while nothing acted on the scene, relative to the energy there was to begin with. */
  gain: number;
  gainTick: number;
  /** Farthest that a body was below the floor with all of its bulk, in metres. */
  sunk: number;
  /** Largest way a body covered in the last second while turning back from one tick to the next, in metres. Only if the scene has been left alone. */
  jitter: number;
  maxSpeed: number;
}

/** Waiting bodies hang far away from everything and from each other. */
const parked = (i: number): Vec3 => [1e4 + 100 * i, 1e4, 0];

function massOf(b: FuzzBody): { mass: number; inertia: Vec3 } {
  const [x, y, z] = b.size;
  if (b.shape === 'box') {
    const mass = 8 * x * y * z * b.density;
    return { mass, inertia: boxInertia(mass, b.size) };
  }
  if (b.shape === 'capsule') {
    const rod = 2 * Math.PI * x * x * y * b.density;
    const caps = (4 / 3) * Math.PI * x ** 3 * b.density;
    const across = rod * (x * x / 4 + y * y / 3) + caps * (0.4 * x * x + y * y + 0.75 * x * y);
    return { mass: rod + caps, inertia: [across, rod * x * x / 2 + caps * 0.4 * x * x, across] };
  }
  const mass = (4 / 3) * Math.PI * x ** 3 * b.density;
  const i = b.shape === 'sphere' ? 0.4 * mass * x * x : 0;
  return { mass, inertia: [i, i, i] };
}

export function fuzzScene(c: FuzzCase): SceneDesc {
  const scene = emptyScene();
  addGround(scene);
  for (const [i, b] of c.bodies.entries()) {
    const waiting = (b.born ?? 0) > 0;
    const id = addBody(scene, {
      ...massOf(b), pos: waiting ? parked(i) : b.pos, rot: b.rot ?? [0, 0, 0, 1], motion: b.fixed ? 'static' : 'dynamic', gravityScale: waiting ? 0 : 1,
      linVel: waiting ? [0, 0, 0] : b.vel ?? [0, 0, 0], angVel: waiting ? [0, 0, 0] : b.spin ?? [0, 0, 0],
    });
    const [x, y] = b.size;
    addCollider(scene, id, b.shape === 'box' ? { type: 'box', half: b.size } : b.shape === 'capsule' ? { type: 'capsule', radius: x, halfLength: y } : { type: 'sphere', radius: x },
      b.shape === 'particle' ? { family: 1 } : {});
  }
  const local = (body: number, p: Vec3): Vec3 => {
    const at = scene.bodies[body]!;
    return Q.rotate(Q.conj(at.rot), [p[0] - at.pos[0], p[1] - at.pos[1], p[2] - at.pos[2]]);
  };
  for (const l of c.links) {
    const [a, b] = [l.a + 1, l.b + 1];
    if (l.kind === 'rope' || l.kind === 'spring') {
      const from = scene.bodies[a]!.pos;
      const to = scene.bodies[b]!.pos;
      const mass = Math.min(...[a, b].map((i) => (scene.bodies[i]!.motion === 'dynamic' ? scene.bodies[i]!.mass : Infinity)));
      addSpring(scene, a, b, Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]), l.kind === 'rope' ? { mode: 'rope' } : { stiffness: 2000 * mass, damping: 2 * mass });
      continue;
    }
    const angular: JointDesc['angular'] = l.kind === 'ball' ? { type: 'free' } : l.kind === 'weld' ? { type: 'fixed' } : { type: 'hinge' };
    const frameA = Q.conj(scene.bodies[a]!.rot);
    const frameB = Q.conj(scene.bodies[b]!.rot);
    addJoint(scene, a, b, local(a, l.at), local(b, l.at), { angular, frameA, frameB, breakForce: l.strength ?? Infinity, collide: l.strength !== undefined });
  }
  return scene;
}

export function playFuzz(c: FuzzCase, options: CpuWorldOptions = { order: 'color' }, watch?: (w: CpuWorld) => void): FuzzReport {
  const scene = fuzzScene(c);
  const w = new CpuWorld(scene, c.params, options);
  const { x, v, gravityScale, mass, flags } = w.bodies;
  const n = c.bodies.length;
  const out: FuzzReport = { finite: true, gain: 0, gainTick: 0, sunk: 0, jitter: 0, maxSpeed: 0 };
  const born = (i: number, tick: number): boolean => (c.bodies[i]!.born ?? 0) <= tick;
  const springs = scene.springs.filter((s) => s.mode === 'spring');
  const energy = (): number => {
    let sum = w.kineticEnergy() + w.gravityEnergy();
    for (const s of springs) {
      const [a, b] = [3 * s.bodyA, 3 * s.bodyB];
      sum += 0.5 * s.stiffness * (Math.hypot(x[a]! - x[b]!, x[a + 1]! - x[b + 1]!, x[a + 2]! - x[b + 2]!) - s.rest) ** 2;
    }
    return sum;
  };
  // What an error may cost: every body lifted by a part of its size, and a share of all the motion there has been.
  let budget = 0;
  let start = 0;
  let holding = false;
  let since = 0;
  const begin = (tick: number): void => {
    const g = Math.hypot(...w.params.gravity);
    start = energy();
    budget = w.kineticEnergy();
    for (let i = 0; i < n; i++) if (flags[i + 1]! & 1 && born(i, tick)) budget += mass[i + 1]! * g * (2 * Math.max(...c.bodies[i]!.size) + Math.max(0, x[3 * i + 4]!)) + mass[i + 1]! * 0.5;
    since = tick;
  };
  const shaken = new Float64Array(n);
  const before = new Float64Array(3 * n);
  begin(0);
  for (let tick = 1; tick <= c.ticks; tick++) {
    let touched = false;
    for (const [i, b] of c.bodies.entries()) {
      if (b.born !== tick) continue;
      x.set(b.pos, 3 * i + 3);
      w.setBodyVelocity(i + 1, b.vel ?? [0, 0, 0], b.spin ?? [0, 0, 0]);
      gravityScale[i + 1] = 1;
      touched = true;
    }
    for (const a of c.actions) {
      if (a.tick !== tick) continue;
      touched = true;
      if (a.do === 'grab') {
        w.grab(a.body + 1, a.local, a.to);
        holding = true;
      } else if (a.do === 'drag') w.moveGrab(a.to);
      else if (a.do === 'release') {
        w.releaseGrab();
        holding = false;
      } else if (a.do === 'params') w.setParams(a.patch);
      else for (let i = 0; i < n; i++) {
        const d: Vec3 = [x[3 * i + 3]! - a.at[0], x[3 * i + 4]! - a.at[1], x[3 * i + 5]! - a.at[2]];
        const r = Math.hypot(...d);
        if (!(flags[i + 1]! & 1) || r > a.radius || r < 1e-6) continue;
        for (let k = 0; k < 3; k++) v[3 * i + 3 + k]! += (a.strength * (1 - r / a.radius) * d[k]!) / r;
      }
    }
    if (touched) begin(tick);
    w.step();
    watch?.(w);
    const e = energy();
    if (!Number.isFinite(e)) return { ...out, finite: false, gain: Infinity, gainTick: tick };
    if (!holding) {
      const gain = (e - start) / Math.max(budget, 1e-9);
      if (gain > out.gain) {
        out.gain = gain;
        out.gainTick = tick;
      }
      // What was lost along the way must not come back either, unless it may hide in the stretch of a link.
      if (c.links.length === 0) start = Math.min(start, e);
    } else since = tick;
    for (let i = 0; i < n; i++) {
      if (!(flags[i + 1]! & 1) || !born(i, tick)) continue;
      out.maxSpeed = Math.max(out.maxSpeed, Math.hypot(v[3 * i + 3]!, v[3 * i + 4]!, v[3 * i + 5]!));
      out.sunk = Math.max(out.sunk, -x[3 * i + 4]! - Math.max(...c.bodies[i]!.size));
      const now = [v[3 * i + 3]!, v[3 * i + 4]!, v[3 * i + 5]!];
      if (tick > c.ticks - 60 && now[0]! * before[3 * i]! + now[1]! * before[3 * i + 1]! + now[2]! * before[3 * i + 2]! < 0) shaken[i]! += Math.hypot(...now) / 60;
      before.set(now, 3 * i);
    }
  }
  if (c.ticks - since > 240) out.jitter = Math.max(0, ...shaken);
  return out;
}

export type FuzzFailure = 'not finite' | 'energy' | 'floor' | 'jitter';

export function judge(r: FuzzReport): FuzzFailure | null {
  if (!r.finite) return 'not finite';
  if (r.gain > 0.25) return 'energy';
  if (r.sunk > 0) return 'floor';
  if (r.jitter > 0.01) return 'jitter';
  return null;
}

const round = (v: number): number => Number(v.toPrecision(4));

function anyRotation(r: Rng): Quat {
  return Q.normalize([r.gauss(), r.gauss(), r.gauss(), r.gauss()]).map(round) as Quat;
}

function anyBody(r: Rng, scale: number, pos: Vec3, ratio: number): FuzzBody {
  const shape = r.pick(['box', 'box', 'sphere', 'capsule'] as const);
  const side = (): number => round(scale * r.range(0.3, 1) * (r.next() < 0.15 ? 0.15 : 1));
  const density = round(1000 * ratio ** r.range(-0.5, 0.5));
  return { shape, size: [side(), side(), side()], density, pos: pos.map(round) as Vec3, rot: r.next() < 0.5 ? [0, 0, 0, 1] : anyRotation(r) };
}

/** What the sliders of the page allow, at an end or anywhere between. */
function anyParams(r: Rng): Partial<SolverParams> {
  const p: Partial<SolverParams> = {};
  const [substeps, iterations] = r.pick([[1, 10], [1, 10], [2, 5], [1, 4], [1, 20], [4, 5], [8, 3]] as const);
  Object.assign(p, { substeps, iterations });
  return p;
}

/** Slider positions that make the solver a different one. Only NaN and falling through the floor count as failures here. */
export function extremeParams(r: Rng): Partial<SolverParams> {
  const p: Partial<SolverParams> = {};
  const set = <K extends keyof SolverParams>(key: K, values: readonly SolverParams[K][]): void => {
    if (r.next() < 0.3) p[key] = r.pick(values);
  };
  set('iterations', [1, 2, 100]);
  set('substeps', [1, 3, 30]);
  set('alpha', [0, 0.5, 1]);
  set('contactAlpha', [0, 0.5, 1]);
  set('beta', [0, 0.1, 1000]);
  set('gamma', [0, 0.5, 0.999]);
  set('kStart', [0.001, 1000]);
  set('frictionScale', [0, 2]);
  set('linearDamping', [0, 10]);
  set('angularDamping', [0, 10]);
  set('stiffnessRescaling', [true]);
  set('postStabilize', [true]);
  set('gravity', [[0, 10, 0], [0, 0, 0], [0, -25, 0]]);
  if ((p.iterations ?? 0) * (p.substeps ?? 0) > 300) delete p.iterations;
  return p;
}

/** A random scene of up to some twenty bodies and up to a handful of actions. */
export function randomCase(seed: number, extreme = false): FuzzCase {
  const r = createRng(seed);
  const bodies: FuzzBody[] = [];
  const links: FuzzLink[] = [];
  const actions: FuzzAction[] = [];
  const scale = round(10 ** r.range(-1.2, 0.3));
  const ratio = r.pick([1, 10, 100, 1e4]);
  const kind = r.int(6);
  if (kind === 0) {
    // A heap, dropped
    const n = 2 + r.int(14);
    for (let i = 0; i < n; i++) bodies.push(anyBody(r, scale, [scale * (2.2 * (i % 2) + r.range(-0.3, 0.3)), scale * (1.5 + 2.2 * Math.floor(i / 4)), scale * 2.2 * (Math.floor(i / 2) % 2)], ratio));
  } else if (kind === 1) {
    // A stack
    const n = 2 + r.int(9);
    let y = 0;
    for (let i = 0; i < n; i++) {
      const size: Vec3 = [round(scale * r.range(0.5, 1)), round(scale * r.range(0.2, 0.6)), round(scale * r.range(0.5, 1))];
      bodies.push({ shape: 'box', size, density: round(1000 * ratio ** r.range(-0.5, 0.5)), pos: [round(0.05 * scale * r.gauss()), round(y + size[1]), round(0.05 * scale * r.gauss())] });
      y += 2 * size[1];
    }
  } else if (kind === 2) {
    // A chain from a peg, with something heavy or light at its end
    const n = 3 + r.int(10);
    const link: Vec3 = [round(0.2 * scale), round(0.45 * scale), round(0.2 * scale)];
    const top = round((n + 2) * scale);
    const joint = r.pick(['ball', 'hinge', 'rope', 'weld'] as const);
    for (let i = 0; i < n; i++) {
      bodies.push({ shape: 'box', size: link, density: 1000, pos: [0, round(top - (i + 0.5) * scale), 0] });
      links.push({ a: i - 1, b: i, at: [0, round(top - i * scale), 0], kind: joint });
    }
    bodies.push({ ...anyBody(r, scale, [0, round(top - (n + 1) * scale), 0], ratio), shape: 'sphere', density: round(1000 * ratio) });
    links.push({ a: n - 1, b: n, at: [0, round(top - n * scale), 0], kind: joint });
    if (r.next() < 0.7) bodies[n]!.vel = [round(r.gauss() * 5), 0, round(r.gauss() * 5)];
  } else if (kind === 3) {
    // A small welded wall
    const [nx, ny] = [2 + r.int(4), 2 + r.int(3)];
    const strength = round(8e3 * scale ** 3 * 10 ** r.range(1, 3));
    const half: Vec3 = [round(scale), round(scale / 2), round(scale / 2)];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      bodies.push({ shape: 'box', size: half, density: 1800, pos: [round((i + 0.5 * (j % 2)) * 2.001 * scale), round((j + 0.5) * scale), 0] });
      const id = bodies.length - 1;
      if (i > 0) links.push({ a: id - 1, b: id, at: [round((i - 0.5 + 0.5 * (j % 2)) * 2.001 * scale), round((j + 0.5) * scale), 0], kind: 'weld', strength });
      if (j > 0) links.push({ a: id - nx, b: id, at: [round((i + 0.25) * 2.001 * scale), round(j * scale), 0], kind: 'weld', strength });
      if (j === 0) links.push({ a: -1, b: id, at: [round(i * 2.001 * scale), 0, 0], kind: 'weld', strength });
    }
  } else if (kind === 4) {
    // A sheet of cloth held at its corners
    const n = 6;
    const pitch = round(scale / 2);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const id = j * n + i;
      bodies.push({ shape: 'particle', size: [round(pitch * 0.3), 0, 0], density: 300, pos: [round((i - 2.5) * pitch), round(2 * scale), round((j - 2.5) * pitch)], fixed: (i === 0 || i === n - 1) && (j === 0 || j === n - 1) });
      if (i > 0) links.push({ a: id - 1, b: id, at: [0, 0, 0], kind: 'spring' });
      if (j > 0) links.push({ a: id - n, b: id, at: [0, 0, 0], kind: 'spring' });
      if (i > 0 && j > 0) links.push({ a: id - n - 1, b: id, at: [0, 0, 0], kind: 'spring' });
    }
  } else {
    // Bodies inside each other
    const n = 2 + r.int(8);
    for (let i = 0; i < n; i++) bodies.push(anyBody(r, scale, [scale * r.range(-0.8, 0.8), scale * r.range(0.2, 2), scale * r.range(-0.8, 0.8)], ratio));
  }
  const present = bodies.length;
  let tick = 1 + r.int(40);
  for (let i = r.int(5); i > 0; i--) {
    tick += r.int(60);
    const what = r.int(5);
    if (what === 0) {
      const body = r.int(present);
      const at = bodies[body]!.pos;
      if (bodies[body]!.fixed) continue;
      const to = (): Vec3 => [round(at[0] + scale * r.gauss() * 4), round(Math.max(0, at[1] + scale * r.gauss() * 3)), round(at[2] + scale * r.gauss() * 4)];
      actions.push({ tick, do: 'grab', body, local: bodies[body]!.shape === 'particle' ? [0, 0, 0] : [round(bodies[body]!.size[0] * 0.8), 0, 0], to: to() });
      for (let k = r.int(4); k > 0; k--) actions.push({ tick: (tick += 5 + r.int(30)), do: 'drag', to: to() });
      actions.push({ tick: (tick += 5 + r.int(40)), do: 'release' });
    } else if (what === 1) {
      const radius = round(scale * 10 ** r.range(-0.7, 0.5));
      const dir = Q.rotate(Q.fromEuler(r.range(0, 6.28), 0, 0), [0, 0, 1]);
      const speed = r.range(1, 100);
      const back = radius + 3 * scale;
      bodies.push({ shape: 'sphere', size: [radius, 0, 0], density: round(10 ** r.range(1.5, 4.3)), pos: [round(-dir[0] * back), round(radius + scale * r.range(0, 2)), round(-dir[2] * back)], vel: [round(dir[0] * speed), 0, round(dir[2] * speed)], born: tick });
    } else if (what === 2) {
      const size = scale * 10 ** r.range(-0.7, 0.5);
      bodies.push({ ...anyBody(r, size, [scale * r.gauss(), size + scale * r.range(0, 3), scale * r.gauss()], 100), born: tick });
    } else if (what === 3) actions.push({ tick, do: 'params', patch: { gravity: [0, r.pick([-30, -1.62, 5, 0, -9.81]), 0] } });
    else actions.push({ tick, do: 'blast', at: [round(scale * r.gauss()), 0, round(scale * r.gauss())], radius: round(scale * r.range(2, 8)), strength: round(r.range(1, 40)) });
  }
  return { bodies, links, params: extreme ? extremeParams(r) : anyParams(r), actions, ticks: tick + 90 + (r.next() < 0.3 ? 300 : 0) };
}

/** Leaves out everything the failure does not need. `fails` says whether a case still shows it. */
export function shrink(c: FuzzCase, fails: (c: FuzzCase) => boolean): FuzzCase {
  let best = structuredClone(c);
  const attempt = (next: FuzzCase): boolean => {
    if (!fails(next)) return false;
    best = next;
    return true;
  };
  for (let round = 0, changed = true; changed && round < 6; round++) {
    changed = false;
    for (const ticks of [0.3, 0.5, 0.7, 0.85, 0.95]) if (attempt({ ...best, ticks: Math.floor(best.ticks * ticks) })) { changed = true; break; }
    for (let i = best.actions.length - 1; i >= 0; i--) if (attempt({ ...best, actions: best.actions.filter((_, k) => k !== i) })) changed = true;
    for (let i = best.links.length - 1; i >= 0; i--) if (attempt({ ...best, links: best.links.filter((_, k) => k !== i) })) changed = true;
    for (let i = best.bodies.length - 1; i >= 0; i--) {
      const next = structuredClone(best);
      next.bodies.splice(i, 1);
      next.links = next.links.filter((l) => l.a !== i && l.b !== i).map((l) => ({ ...l, a: l.a > i ? l.a - 1 : l.a, b: l.b > i ? l.b - 1 : l.b }));
      const dropped = next.actions.some((a) => a.do === 'grab' && a.body === i);
      next.actions = next.actions.filter((a) => !(dropped && (a.do === 'grab' || a.do === 'drag' || a.do === 'release')))
        .map((a) => (a.do === 'grab' && a.body > i ? { ...a, body: a.body - 1 } : a));
      if (attempt(next)) changed = true;
    }
    for (const key of Object.keys(best.params) as (keyof SolverParams)[]) {
      const params = { ...best.params };
      delete params[key];
      if (attempt({ ...best, params })) changed = true;
    }
    for (let i = 0; i < best.bodies.length; i++) for (const key of ['rot', 'vel', 'spin'] as const) {
      if (!best.bodies[i]![key]) continue;
      const next = structuredClone(best);
      delete next.bodies[i]![key];
      if (attempt(next)) changed = true;
    }
  }
  return best;
}
