// Where the view behind a vehicle has to be and which way it has to look, as smooth as the picture. The graphics card tells where the vehicle is a few
// frames late and not at every tick. From its speed follows where it is in the picture that is being drawn now; what this misses is made good softly.
import type { Quat, Vec3 } from '../scene/types.ts';
import * as quat from '../math/quat.ts';

/** Per second: how fast the view makes good what it is off by, over the ground and upwards. Bumps of the road are too quick to be passed on. */
const ALONG = 7;
const UP = 3.5;
/** Per second: how fast the view swings round behind the vehicle. It starts and ends softly. */
const SWING = 3;
/** Per second: how closely the speed follows what two answers in a row say. */
const PACE = 12;
/** Metres between two answers that no vehicle travels: the world has jumped in time. */
const JUMP = 3;
/** Seconds for which the last known speed is worth something. */
const TRUST = 0.25;

/** A distance that a critically damped spring closes, solved exactly, so that the length of a frame does not matter. */
class Ease {
  off = 0;
  private rate = 0;

  constructor(private readonly quickness: number) {}

  /** The goal has moved by `off`, and has become faster by `rate`, all at once. What follows it does not. */
  shift(off: number, rate = 0): void {
    this.off -= off;
    this.rate -= rate;
  }

  run(dt: number): void {
    const push = (this.rate + this.quickness * this.off) * dt, decay = Math.exp(-this.quickness * dt);
    this.off = (this.off + push) * decay;
    this.rate = (this.rate - this.quickness * push) * decay;
    if (Math.abs(this.off) + Math.abs(this.rate) < 1e-4) this.off = this.rate = 0;
  }
}

export class Chase {
  private speed: Vec3 = [0, 0, 0];
  private seen: { tick: number; at: Vec3 } | null = null;
  private length = 1 / 60;
  /** The latest picture: its place in time in ticks, where the vehicle was thought to be in it, and at what speed. */
  private last: { shown: number; goal: Vec3; speed: Vec3 } | null = null;
  private readonly behind = [new Ease(ALONG), new Ease(UP), new Ease(ALONG)] as const;
  private wanted = 0;
  private readonly swing = new Ease(SWING);

  /** `built`: how the body stands in the scene. */
  constructor(private readonly built: Quat) {}

  /** What was measured at the end of a tick. Without `turn` the view keeps its direction. `dt`: length of a tick in seconds. */
  hear(tick: number, at: Vec3, turn: Quat | undefined, dt: number): void {
    const { seen } = this;
    if (seen?.tick === tick) return;
    this.length = dt;
    // On the way back in time both differences are negative.
    const span = seen ? (tick - seen.tick) * dt : 0;
    if (seen && Math.hypot(...at.map((x, i) => x - seen.at[i]!)) < JUMP) {
      const share = 1 - Math.exp(-PACE * Math.abs(span));
      this.speed = this.speed.map((v, i) => v + ((at[i]! - seen.at[i]!) / span - v) * share) as Vec3;
    } else this.speed = [0, 0, 0];
    this.seen = { tick, at: [...at] };
    if (!turn) return;
    // The way its nose has turned over the ground since it was built. Standing on it, it has none.
    const nose = quat.rotate(quat.mul(turn, quat.conj(this.built)), [0, 0, -1]);
    if (Math.hypot(nose[0], nose[2]) < 0.5) return;
    const angle = Math.atan2(-nose[0], -nose[2]) - this.wanted, by = Math.atan2(Math.sin(angle), Math.cos(angle));
    this.wanted += by;
    this.swing.shift(by);
  }

  /** How far the view has to travel and to turn in a frame of `dt` real seconds. `shown`: the moment that the picture shows, in ticks. */
  update(dt: number, shown: number): { by: Vec3; turn: number } {
    const { seen, last, length, swing } = this, before = this.wanted + swing.off;
    if (!seen) return { by: [0, 0, 0], turn: 0 };
    // Up and down it is only followed: over bumps, its speed says nothing about where it will be.
    const speed: Vec3 = [this.speed[0], 0, this.speed[2]];
    const ahead = Math.max(-TRUST, Math.min(TRUST, (shown - seen.tick) * length));
    const goal = seen.at.map((x, i) => x + speed[i]! * ahead) as Vec3;
    this.last = { shown, goal, speed };
    if (!last) return { by: [0, 0, 0], turn: 0 };
    const passed = (shown - last.shown) * length;
    const by = goal.map((x, i) => {
      const ease = this.behind[i]!, from = last.goal[i]! + ease.off;
      // Where the goal would have been a picture ago, had this been known.
      ease.shift(x - speed[i]! * passed - last.goal[i]!, dt > 0 && Math.abs(passed) < 4 * dt ? (speed[i]! - last.speed[i]!) * (passed / dt) : 0);
      ease.run(dt);
      return x + ease.off - from;
    }) as Vec3;
    swing.run(dt);
    return { by, turn: this.wanted + swing.off - before };
  }

  /** m/s over the ground. */
  get pace(): number { return Math.hypot(this.speed[0], this.speed[2]); }
}
