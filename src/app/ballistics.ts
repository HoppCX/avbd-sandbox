// Where a thrown ball will go. Steps through time exactly like the solver, so that the ball follows the line that was drawn for it.
import * as v3 from '../math/vec.ts';
import type { SolverParams, Vec3 } from '../scene/types.ts';

type Air = Pick<SolverParams, 'gravity' | 'dt' | 'substeps' | 'linearDamping'>;

/** Rounds of correcting the aim by the miss. Three are enough for flat throws. */
const ROUNDS = 5;

/** Positions after every tick, the start included, for at most `ticks` ticks or until `stop` says so. */
export function flight(from: Vec3, velocity: Vec3, air: Air, ticks: number, stop?: (at: Vec3) => boolean): Vec3[] {
  const h = air.dt / air.substeps, keep = 1 / (1 + air.linearDamping * h);
  const path: Vec3[] = [from];
  let p = from, v = velocity;
  for (let t = 0; t < ticks; t++) {
    for (let s = 0; s < air.substeps; s++) {
      const moved = v3.addScaled(v, air.gravity, h);
      p = v3.addScaled(p, moved, h);
      v = v3.scale(moved, keep);
    }
    path.push(p);
    if (stop?.(p)) break;
  }
  return path;
}

/** How far the path passes from a point where it comes closest, as a vector from there to the point. */
function miss(path: readonly Vec3[], target: Vec3): Vec3 {
  let best: Vec3 = v3.sub(target, path[0]!);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, step = v3.sub(path[i]!, a);
    const t = Math.min(1, Math.max(0, v3.dot(v3.sub(target, a), step) / Math.max(1e-12, v3.lengthSq(step))));
    const gap = v3.sub(target, v3.addScaled(a, step, t));
    if (v3.lengthSq(gap) < v3.lengthSq(best)) best = gap;
  }
  return best;
}

/** The velocity of this size that sends a ball from one point through another, by the flatter of the two ways, or as near to it as it gets. */
export function aim(from: Vec3, target: Vec3, speed: number, air: Air): Vec3 {
  const distance = v3.distance(from, target);
  const ticks = Math.min(600, Math.ceil((2.5 * distance) / Math.max(speed, 0.1) / air.dt) + 2);
  let at = target, best = v3.scale(v3.normalize(v3.sub(target, from)), speed), least = Infinity;
  for (let n = 0; n < ROUNDS; n++) {
    const velocity = v3.scale(v3.normalize(v3.sub(at, from)), speed);
    const gap = miss(flight(from, velocity, air, ticks), target), size = v3.length(gap);
    if (size < least) { least = size; best = velocity; }
    if (size < 0.01) break;
    at = v3.add(at, gap);
  }
  return best;
}

/** The same line with `count` steps of equal length. */
export function evenly(path: readonly Vec3[], count: number): Vec3[] {
  const steps = path.slice(1).map((p, i) => v3.distance(p, path[i]!)), length = steps.reduce((sum, s) => sum + s, 0);
  let i = 0, passed = 0;
  return Array.from({ length: count + 1 }, (_, k) => {
    const at = (length * k) / count;
    while (i < steps.length - 1 && passed + steps[i]! < at) passed += steps[i++]!;
    const a = path[i]!, b = path[i + 1] ?? a;
    return v3.addScaled(a, v3.sub(b, a), steps[i] ? Math.min(1, (at - passed) / steps[i]!) : 0);
  });
}
