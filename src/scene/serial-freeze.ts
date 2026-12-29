// From a running world to one that can be saved, and back: what is gone is left out, the rest moves up, and the script of the scene it began as
// learns where its bodies are now.
import { DEFAULT_PARAMS } from '../sim/defaults.ts';
import type { Snapshot } from '../sim/types.ts';
import { FARTHEST, FASTEST, sliced, type Origin, type SavedWorld } from './serial.ts';
import type { BendDesc, CameraDesc, Hold, SceneDesc, SceneRuntime, SolverParams, SpringDesc, SurfaceDesc, Vec3 } from './types.ts';

/** Numbers per body in the arrays of a snapshot. */
const POSE = 8;
const VELOCITY = 12;
const NO_SPRING = 0xffffffff;

export interface View {
  title: string;
  camera: CameraDesc;
  still: boolean;
  /** The scene that the world began as, and the ticks since then. Its indices are those of `scene.bodies` and `scene.joints` when the world was made. */
  origin: Origin | null;
}

/** Only what differs from the defaults, because the defaults may get better. */
const ownParams = (params: Readonly<SolverParams>): Partial<SolverParams> =>
  Object.fromEntries(Object.entries(params).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(DEFAULT_PARAMS[key as keyof SolverParams])));

/** The notes of a script under the new numbers of a world. What a magnet holds is all that they say about bodies and joints that came about at run time. */
function renumber(memory: string, body: (old: number) => number, joint: (old: number) => number): string {
  return JSON.stringify(JSON.parse(memory || '[]', (_, value: unknown) => {
    if (typeof value !== 'object' || value === null || Object.keys(value).sort().join() !== 'body,joint') return value;
    const hold = value as Hold, now = { body: body(hold.body), joint: joint(hold.joint) };
    return now.body < 0 || now.joint < 0 ? { body: -1, joint: -1 } : now;
  }));
}

/** Goes in slices, like everything about large worlds. */
export function* freeze(s: Snapshot, { title, camera, still, origin }: View): Generator<void, SavedWorld> {
  const count = s.bodies.length;
  const vector = (from: Float32Array, at: number): Vec3 => [from[at]!, from[at + 1]!, from[at + 2]!];
  const inReach = (v: Vec3, most: number): boolean => v.every((x) => Math.abs(x) <= most);
  const slow = (v: Vec3): Vec3 => v.map((x) => Math.min(FASTEST, Math.max(-FASTEST, Number.isFinite(x) ? x : 0))) as Vec3;

  // Bodies without any part and without a link are the nails that nothing hangs from any more.
  const used = new Uint8Array(count);
  yield* sliced(s.colliders.length, (i) => { used[s.colliders[i]!.body] = 1; });
  yield* sliced(s.visuals.length, (i) => { used[s.visuals[i]!.body] = 1; });
  for (const links of [s.joints, s.springs]) {
    yield* sliced(links.length, (i) => {
      const link = links[i];
      if (link) used[link.bodyA] = used[link.bodyB] = 1;
    });
  }
  yield* sliced(s.tets.length, (i) => { for (const b of s.tets[i]!.bodies) used[b] = 1; });
  const { bends: allBends = [] } = s;
  yield* sliced(allBends.length, (i) => { for (const b of allBends[i]!.bodies) used[b] = 1; });

  /** The new index of every body, or -1. */
  const place = new Int32Array(count).fill(-1);
  const bodies: SceneDesc['bodies'] = [], from: number[] = [];
  yield* sliced(count, (i) => {
    const body = s.bodies[i]!, pos = vector(s.poses, i * POSE);
    if (s.removed.has(i) || !inReach(pos, FARTHEST) || (!used[i] && body.motion !== 'dynamic')) return;
    const at = i * POSE + 4, rot = [s.poses[at]!, s.poses[at + 1]!, s.poses[at + 2]!, s.poses[at + 3]!], length = Math.hypot(...rot);
    if (!(length > 0.5 && length < 2)) return;
    place[i] = bodies.length;
    from.push(i);
    bodies.push({ ...body, pos, rot: rot.map((x) => x / length) as typeof body.rot, linVel: slow(vector(s.velocities, i * VELOCITY)), angVel: slow(vector(s.velocities, i * VELOCITY + 4)) });
  });
  const here = (body: number): boolean => place[body]! >= 0;

  const colliders: SceneDesc['colliders'] = [], visuals: SceneDesc['visuals'] = [], joints: SceneDesc['joints'] = [], springs: SpringDesc[] = [], tets: SceneDesc['tets'] = [];
  const jointsFrom: number[] = [], springsFrom: number[] = [], springAt = new Int32Array(s.springs.length).fill(-1);
  yield* sliced(s.colliders.length, (i) => { const c = s.colliders[i]!; if (here(c.body)) colliders.push({ ...c, body: place[c.body]! }); });
  yield* sliced(s.visuals.length, (i) => { const v = s.visuals[i]!; if (here(v.body)) visuals.push({ ...v, body: place[v.body]! }); });
  yield* sliced(s.joints.length, (i) => {
    const j = s.joints[i];
    if (!j || !here(j.bodyA) || !here(j.bodyB)) return;
    jointsFrom.push(i);
    joints.push({ ...j, bodyA: place[j.bodyA]!, bodyB: place[j.bodyB]! });
  });
  yield* sliced(s.springs.length, (i) => {
    const spring = s.springs[i];
    if (!spring || !here(spring.bodyA) || !here(spring.bodyB)) return;
    springAt[i] = springs.length;
    springsFrom.push(i);
    springs.push({ ...spring, bodyA: place[spring.bodyA]!, bodyB: place[spring.bodyB]! });
  });
  yield* sliced(s.tets.length, (i) => {
    const t = s.tets[i]!;
    if (!t.bodies.every(here)) return;
    const rest = t.rest ?? t.bodies.map((b) => s.bodies[b]!.pos);
    tets.push({ ...t, bodies: t.bodies.map((b) => place[b]!) as typeof t.bodies, rest: rest as NonNullable<typeof t.rest> });
  });

  const bends: BendDesc[] = [];
  yield* sliced(allBends.length, (i) => {
    const b = allBends[i]!;
    if (!b.bodies.every(here) || b.springs.some((k) => k !== NO_SPRING && springAt[k]! < 0)) return;
    bends.push({ ...b, bodies: b.bodies.map((v) => place[v]!) as typeof b.bodies, springs: b.springs.map((k) => (k === NO_SPRING ? k : springAt[k]!)) as typeof b.springs });
  });

  const surfaces: SurfaceDesc[] = [];
  for (const surface of s.surfaces) {
    const { triangles, tearSprings, uvs } = surface, left: number[] = [];
    yield* sliced(triangles.length / 3, (t) => {
      for (let k = 3 * t; k < 3 * t + 3; k++) if (!here(triangles[k]!) || (tearSprings && tearSprings[k] !== NO_SPRING && springAt[tearSprings[k]!]! < 0)) return;
      left.push(t);
    });
    const corners = (i: number): number => 3 * left[Math.floor(i / 3)]! + (i % 3);
    surfaces.push({
      ...surface, triangles: Uint32Array.from({ length: 3 * left.length }, (_, i) => place[triangles[corners(i)]!]!),
      ...(tearSprings && { tearSprings: Uint32Array.from({ length: 3 * left.length }, (_, i) => (tearSprings[corners(i)] === NO_SPRING ? NO_SPRING : springAt[tearSprings[corners(i)]!]!)) }),
      ...(uvs && { uvs: Float32Array.from({ length: 6 * left.length }, (_, i) => uvs[2 * corners(i >> 1) + (i & 1)]!) }),
    });
    yield;
  }

  const scene: SceneDesc = { bodies, colliders, visuals, materials: [...s.materials], joints, springs, tets, surfaces, camera, params: ownParams(s.params) };
  if (bends.length > 0) scene.bends = bends;
  if (s.follow !== undefined && here(s.follow)) scene.follow = place[s.follow]!;
  if (s.spawnHeadroom !== undefined) scene.spawnHeadroom = s.spawnHeadroom;
  return {
    title, scene, still,
    origin: origin && {
      ...origin,
      memory: renumber(origin.memory, (i) => place[i] ?? -1, (i) => jointsFrom.indexOf(i)),
      ...(origin.springs && springs.some((x) => x.mode !== 'spring') && { springs: Int32Array.from(springsFrom, (i) => origin.springs![i] ?? -1) }),
      bodies: Int32Array.from(from, (i) => origin.bodies[i] ?? -1), joints: Int32Array.from(jointsFrom, (i) => origin.joints[i] ?? -1),
    },
  };
}

/** Gives a script that has just been built the notes of another run. Only what is of the same kind is taken over: the notes may come from a stranger. */
export function recall(memory: object[], saved: string): void {
  const take = (into: object, from: unknown): void => {
    if (typeof from !== 'object' || from === null) return;
    const now = into as Record<string, unknown>, then = from as Record<string, unknown>;
    for (const key of Object.keys(now)) {
      const own = now[key], other = Object.hasOwn(then, key) ? then[key] : undefined;
      if (typeof own === 'object' && own !== null) take(own, other);
      else if (typeof own === typeof other && (typeof other !== 'number' || Number.isFinite(other))) now[key] = other;
    }
  };
  try {
    take(memory, JSON.parse(saved));
  } catch {
    // Without notes it starts afresh.
  }
}

/** Lets the script of `original` run in a saved world: same clock, same bodies and joints under their new numbers, and nothing for those that are gone. */
export function resume(script: NonNullable<SceneDesc['update']>, origin: Origin, dt: number): NonNullable<SceneDesc['update']> {
  const reverse = (list: ArrayLike<number>): Map<number, number> => {
    const map = new Map<number, number>();
    for (let i = 0; i < list.length; i++) if (list[i]! >= 0) map.set(list[i]!, i);
    return map;
  };
  const bodies = reverse(origin.bodies), joints = reverse(origin.joints), springs = reverse(origin.springs ?? []);
  let lost = false;
  return (rt) => {
    if (lost) return;
    const runtime: SceneRuntime = {
      time: rt.time + origin.tick * dt, tick: rt.tick + origin.tick, input: rt.input, spawn: (spec) => rt.spawn(spec), field: (event) => rt.field(event),
      setWind: (wind) => rt.setWind?.(wind),
      setBodyVelocity: (body, lin, ang) => { const now = bodies.get(body); if (now !== undefined) rt.setBodyVelocity(now, lin, ang); },
      setMotorSpeed: (joint, speed) => { const now = joints.get(joint); if (now !== undefined) rt.setMotorSpeed(now, speed); },
      setReelSpeed: (spring, speed) => { const now = springs.get(spring); if (now !== undefined) rt.setReelSpeed?.(now, speed); },
      grip: (hold, holder, spec) => { const now = bodies.get(holder); if (now !== undefined) rt.grip?.(hold, now, spec); },
      release: (hold) => rt.release?.(hold),
      ...(rt.watched && { watched: new Map([...rt.watched].flatMap(([now, at]) => { const body = origin.bodies[now] ?? -1; return body < 0 ? [] : [[body, at] as const]; })) }),
    };
    try {
      script(runtime);
    } catch (e) {
      // It cannot make sense of its notes. The world does without it.
      lost = true;
      console.error(e);
    }
  };
}
