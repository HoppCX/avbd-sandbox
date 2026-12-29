// Where a vehicle is and where it is heading, as smooth as the picture. The graphics card tells both a few frames late and not at every frame; between two
// answers the vehicle is taken to go on as it did.
import type { Quat, Vec3 } from '../scene/types.ts';
import * as quat from '../math/quat.ts';

/** Per second: how fast the estimate follows what is known. Bumps of the road are not passed on to the viewer. */
const ALONG = 10;
const UP = 2.5;
/** Per second: how fast the view swings round behind the vehicle. It starts and ends softly. */
const SWING = 2.2;
/** Metres between two answers that no vehicle travels: the world has jumped in time. */
const JUMP = 3;

export class Chase {
  private at: Vec3 | null = null;
  private speed: Vec3 = [0, 0, 0];
  private seen: { tick: number; at: Vec3 } | null = null;
  private heading = 0;
  private wanted = 0;
  private turning = 0;

  /** `built`: how the body stands in the scene. */
  constructor(private readonly built: Quat) {}

  /** What was measured at the end of a tick. */
  hear(tick: number, at: Vec3, turn: Quat | undefined, dt: number): void {
    const { seen } = this;
    if (seen?.tick === tick) return;
    const far = seen ? Math.hypot(at[0] - seen.at[0], at[1] - seen.at[1], at[2] - seen.at[2]) : 0;
    if (seen && tick > seen.tick && far < JUMP) {
      const span = (tick - seen.tick) * dt;
      this.speed = this.speed.map((v, i) => v + ((at[i]! - seen.at[i]!) / span - v) * Math.min(1, 12 * span)) as Vec3;
    } else this.speed = [0, 0, 0];
    this.seen = { tick, at };
    this.at ??= [...at];
    if (!turn) return;
    // The way its nose has turned over the ground since it was built. Standing on it, it has none.
    const nose = quat.rotate(quat.mul(turn, quat.conj(this.built)), [0, 0, -1]);
    if (Math.hypot(nose[0], nose[2]) < 0.5) return;
    const angle = Math.atan2(-nose[0], -nose[2]);
    this.wanted += Math.atan2(Math.sin(angle - this.wanted), Math.cos(angle - this.wanted));
  }

  /** How far the view has to travel and to turn in a frame of `dt` seconds, `passed` of them in the world. */
  update(dt: number, passed: number): { by: Vec3; turn: number } {
    const { seen, at, speed } = this;
    if (!seen || !at) return { by: [0, 0, 0], turn: 0 };
    const by = at.map((x, i) => {
      const goal = seen.at[i]!, rate = i === 1 ? UP : ALONG;
      // Following a moving goal from behind by a steady distance, which the speed makes up for.
      return i === 1 ? (goal - x) * (1 - Math.exp(-rate * dt)) : speed[i]! * passed + (goal - x) * (1 - Math.exp(-rate * dt));
    }) as Vec3;
    if (Math.hypot(...by) < 1e-6) by.fill(0);
    this.at = at.map((x, i) => x + by[i]!) as Vec3;
    // A critically damped spring, solved exactly.
    const away = this.heading - this.wanted, push = (this.turning + SWING * away) * dt, decay = Math.exp(-SWING * dt), before = this.heading;
    this.heading = this.wanted + (away + push) * decay;
    this.turning = (this.turning - SWING * push) * decay;
    if (Math.abs(this.heading - this.wanted) + Math.abs(this.turning) < 1e-4) {
      this.heading = this.wanted;
      this.turning = 0;
    }
    return { by, turn: this.heading - before };
  }

  /** m/s over the ground. */
  get pace(): number { return Math.hypot(this.speed[0], this.speed[2]); }
}
