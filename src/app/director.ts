// Leads the view through a scene that shows itself. Every shot has a cue in the scene, not on the clock, so the camera is where something
// happens whatever the speed, and goes back with the scene when it is rewound.
import type { CameraDesc, SceneDesc, ShotDesc, Vec3 } from '../scene/types.ts';
import * as v3 from '../math/vec.ts';

/** Per second: how fast the view swings over to the next shot. It starts and arrives softly. */
const SWING = 2.6;

/** Target x, y, z, logarithm of the distance, yaw, pitch. */
type View = [number, number, number, number, number, number];
const pack = (c: CameraDesc, about: Vec3 = [0, 0, 0]): View => [...v3.add(c.target, about), Math.log(c.distance), c.yaw, c.pitch];

export class Director {
  private readonly now: View;
  private readonly speed: View = [0, 0, 0, 0, 0, 0];

  /** The present shot, counted from 1; 0 is the view of the whole. */
  private shot = 0;
  private tick = 0;

  constructor(private readonly scene: SceneDesc) { this.now = pack(scene.camera); }

  /** Goes on to the latest shot whose cue has come. A body may come back past its cue; only an earlier tick leads back to an earlier shot. */
  private follow(positions: ReadonlyMap<number, Vec3>, tick: number): ShotDesc | undefined {
    const shots = this.scene.shots ?? [];
    const latest = 1 + shots.findLastIndex(({ cue }) => {
      const at = positions.get(cue.body);
      return at !== undefined && v3.distance(at, this.scene.bodies[cue.body]!.pos) > cue.moved;
    });
    this.shot = tick < this.tick ? latest : Math.max(this.shot, latest);
    this.tick = tick;
    return shots[this.shot - 1];
  }

  /** The view `dt` seconds later, given where the watched bodies were at a tick. */
  update(positions: ReadonlyMap<number, Vec3>, tick: number, dt: number): CameraDesc {
    const shot = this.follow(positions, tick);
    const goal = pack(shot?.camera ?? this.scene.camera, shot?.follow === undefined ? undefined : positions.get(shot.follow));
    const { now, speed } = this;
    // A critically damped spring, solved exactly, so that the way does not depend on the frame rate.
    const decay = Math.exp(-SWING * dt);
    let left = 0;
    for (let i = 0; i < now.length; i++) {
      const away = now[i]! - goal[i]!, push = (speed[i]! + SWING * away) * dt;
      now[i] = goal[i]! + (away + push) * decay;
      speed[i] = (speed[i]! - SWING * push) * decay;
      left = Math.max(left, Math.abs(now[i]! - goal[i]!), Math.abs(speed[i]!));
    }
    // Arrive rather than creep: a view that stands still does not have to be drawn again.
    if (left < 1e-3) { now.splice(0, now.length, ...goal); speed.fill(0); }
    return { target: [now[0], now[1], now[2]], distance: Math.exp(now[3]), yaw: now[4], pitch: now[5] };
  }
}
