// The camera: orbits a target, follows its goals smoothly, and keeps moving a little when let go. It also has moves of its own: one that opens a
// scene, a slow sway when nobody has done anything for a while. Any of them ends where it is as soon as somebody takes over.
import type { CameraDesc, Vec3 } from '../scene/types.ts';
import type { CameraState } from '../render/types.ts';
import * as v3 from '../math/vec.ts';

export const DEFAULT_FOV = 0.72;
/** Scenes are framed for this aspect ratio, with a margin above and below. Where less than that is free, the view steps back until it fits. */
export const DESIGN_ASPECT = 1.45;
const DESIGN_HEIGHT = 0.8;
const MAX_PITCH = 1.54;
const MIN_PITCH = -0.6;
/** Per second: how fast the view closes in on its goal while it is dragged and while it zooms, and how fast a flick dies down. */
const FOLLOW = 22, FOLLOW_ZOOM = 10;
const FLING_DECAY = 5;
/** Behind a vehicle: seconds after the last touch until the view goes back there, and per second how fast. */
const LEAVE_ALONE = 4;
const RETURN = 1.1;
/** Radians per pixel dragged. */
const TURN_RATE = 0.0055;
/** Seconds for the way home or to a closer look. */
const GLIDE = 0.8;
/** Seconds without any input until the view begins to sway, radians it sways by, and seconds for there and back. */
const IDLE = 14, SWAY = 0.05, SWAY_PERIOD = 48;

interface Orbit { target: Vec3; distance: number; yaw: number; pitch: number }
/** A move with a beginning and an end, towards the goal. */
interface Glide { from: Orbit; time: number; seconds: number; ease: (t: number) => number }
export interface Ray { origin: Vec3; direction: Vec3 }
/** CSS pixels that panels cover along each edge of the canvas. */
export interface Insets { left: number; top: number; right: number; bottom: number }

const NOTHING: Readonly<Insets> = { left: 0, top: 0, right: 0, bottom: 0 };
const EDGES = ['left', 'top', 'right', 'bottom'] as const;

const copy = (o: Orbit): Orbit => ({ ...o, target: [...o.target] });
const between = (a: Orbit, b: Orbit, t: number): Orbit => ({
  target: v3.lerp(a.target, b.target, t), distance: Math.exp(mix(Math.log(a.distance), Math.log(b.distance), t)), yaw: mix(a.yaw, b.yaw, t), pitch: mix(a.pitch, b.pitch, t),
});
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const easeOut = (t: number): number => 1 - (1 - t) ** 4;
const easeInOut = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3);

export class OrbitCamera {
  /** Lowest height the eye may sink to. */
  floor: number | null = null;
  /** The ratio of width to height that the scene needs to be all there. */
  aspect = DESIGN_ASPECT;
  private home: Orbit = { target: [0, 1, 0], distance: 10, yaw: 0, pitch: 0.3 };
  private goal = copy(this.home);
  private now = copy(this.home);
  private fov = DEFAULT_FOV;
  private exact = false;
  /** Somebody has taken the camera from whatever leads it. */
  private held = false;
  private follow = FOLLOW;
  /** What is left of a flick: radians per second for a turn, pixels per second for a pan. */
  private fling = { yaw: 0, pitch: 0, x: 0, y: 0 };
  private glide: Glide | null = null;
  private waits = false;
  /** Whether the view may sway when nobody does anything. */
  sways = false;
  private idle = 0;
  /** Seconds into the sway, how much of it there is (0..1), and which way it goes first. */
  private sway = { time: 0, amount: 0, side: 1 };
  /** Canvas size in CSS pixels. */
  private width = 1;
  private height = 1;
  private inset = { goal: { ...NOTHING }, now: { ...NOTHING } };
  /** How far the view has travelled with something since its scene was framed. */
  private carried: Vec3 = [0, 0, 0];
  /** How far it has turned with it, or null while it does not travel behind anything. */
  private turned: number | null = null;
  /** Seconds since the person moved the view. */
  private untouched = Infinity;

  /** Centres the view in what the panels leave free. */
  setInsets(insets: Partial<Insets>): void { this.inset.goal = { ...NOTHING, ...insets }; }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
  }

  /** Jumps to a scene's opening view. `exact`: the view has been fitted to this window already. */
  frame(desc: CameraDesc, exact = false): void {
    this.exact = exact;
    this.held = false;
    const { target, distance, yaw, pitch } = desc;
    this.home = { target: [...target], distance, yaw, pitch };
    this.fov = desc.fov ?? DEFAULT_FOV;
    this.goal = copy(this.home);
    this.now = copy(this.home);
    this.settle();
    this.stop();
    this.glide = null;
    this.idle = 0;
    this.sway.amount = 0;
    this.carried = [0, 0, 0];
    this.turned = null;
    this.untouched = Infinity;
  }

  /**
   * Swings into the view from a little further away and to the side. `share` of 1 is the full move, for the first scene of a visit. `waits`: it
   * stays at the start until go() is called.
   */
  open(share: number, waits = false): void {
    const { goal } = this;
    const from = { target: goal.target, distance: goal.distance * (1 + 0.24 * share), yaw: goal.yaw + 0.5 * share, pitch: clampPitch(goal.pitch + 0.1 * share) };
    this.stop();
    this.glideFrom(from, 1.4 + 2 * share, easeOut);
    this.waits = waits;
  }

  go(): void { this.waits = false; }

  private glideFrom(from: Orbit, seconds: number, ease: (t: number) => number): void {
    this.glide = { from: copy(from), time: 0, seconds, ease };
    this.waits = false;
    this.now = copy(from);
  }

  private stop(): void { this.fling = { yaw: 0, pitch: 0, x: 0, y: 0 }; }

  /** Somebody is there. The view stays where it has swayed to. */
  wake(): void {
    this.idle = 0;
    if (this.sway.amount === 0) return;
    const { yaw, pitch } = this.swayed();
    for (const o of [this.goal, this.now]) { o.yaw += yaw; o.pitch += pitch; }
    this.sway.amount = 0;
  }

  /** Somebody moves the camera: it goes on from what is on the screen. */
  private take(): void {
    this.held = true;
    this.untouched = 0;
    this.wake();
    if (!this.glide) return;
    this.glide = null;
    this.goal = copy(this.now);
  }

  private swayed(): { yaw: number; pitch: number } {
    const { time, amount, side } = this.sway, turn = (2 * Math.PI * time) / SWAY_PERIOD;
    return { yaw: side * SWAY * amount * Math.sin(turn), pitch: 0.3 * SWAY * amount * Math.sin(0.7 * turn) };
  }

  /** The same scene built anew, perhaps in another size: its opening view replaces the old one, but not a view that somebody has chosen. */
  reframe(desc: CameraDesc): void {
    this.rewind();
    const { strayed } = this;
    this.home = { target: [...desc.target], distance: desc.distance, yaw: desc.yaw, pitch: desc.pitch };
    if (!strayed) this.goal = copy(this.home);
  }

  /** Gives the panels their room at once. */
  settle(): void { this.inset.now = { ...this.inset.goal }; }

  /** The scene starts again where it began: whatever the view has followed is back there too. */
  private rewind(): void {
    const back = v3.scale(this.carried, -1);
    for (const o of [this.home, this.goal, this.now, ...(this.glide ? [this.glide.from] : [])]) {
      o.target = v3.add(o.target, back);
      o.yaw -= this.turned ?? 0;
    }
    this.carried = [0, 0, 0];
    this.turned = null;
  }

  /** Whether the person has left the opening view far enough to want help with finding the way back. */
  get strayed(): boolean {
    // It finds its way back by itself.
    if (this.turned !== null && this.untouched > LEAVE_ALONE) return false;
    const { goal, home } = this;
    const turned = Math.abs(goal.yaw - home.yaw) % (2 * Math.PI);
    return v3.distance(goal.target, home.target) > 0.15 * home.distance || Math.abs(Math.log(goal.distance / home.distance)) > 0.25
      || Math.min(turned, 2 * Math.PI - turned) > 0.35 || Math.abs(goal.pitch - home.pitch) > 0.35;
  }

  /** Glides back to the opening view, the short way round, or to the action where the scene leads the camera. */
  reset(): void {
    this.take();
    this.held = false;
    this.untouched = Infinity;
    this.goal = copy(this.home);
    this.goal.yaw += Math.round((this.now.yaw - this.home.yaw) / (2 * Math.PI)) * 2 * Math.PI;
    this.stop();
    this.glideFrom(this.now, GLIDE, easeInOut);
  }

  /** The current goal, for links that restore the view. They start the scene anew, so a ride does not count. */
  describe(): CameraDesc { return { ...this.goal, target: v3.sub(this.goal.target, this.carried), yaw: this.goal.yaw - (this.turned ?? 0) }; }

  /** Goes to a described view without making it the scene's own. */
  jump(desc: CameraDesc): void {
    this.take();
    this.goal = { target: [...desc.target], distance: desc.distance, yaw: desc.yaw, pitch: desc.pitch };
    this.now = copy(this.goal);
    this.glide = null;
  }

  /** Drag by CSS pixels. */
  orbit(dx: number, dy: number): void {
    this.take();
    this.follow = FOLLOW;
    this.goal.yaw -= dx * TURN_RATE;
    this.goal.pitch = clampPitch(this.goal.pitch + dy * TURN_RATE);
    this.stop();
  }

  /** Let go of a drag that was moving at this many pixels per second. */
  release(vx: number, vy: number, drag: 'orbit' | 'pan' = 'orbit'): void {
    this.stop();
    if (drag === 'pan') Object.assign(this.fling, { x: 0.5 * vx, y: 0.5 * vy });
    else Object.assign(this.fling, { yaw: -0.5 * vx * TURN_RATE, pitch: 0.35 * vy * TURN_RATE });
  }

  /** Moves the scene with the cursor, as if held at the depth of the target. */
  pan(dx: number, dy: number): void {
    this.take();
    this.follow = FOLLOW;
    this.stop();
    this.shift(dx, dy);
  }

  private shift(dx: number, dy: number): void {
    const { right, up } = this.basis();
    const metres = 1 / this.pixelsPerMetre();
    this.goal.target = this.above(v3.addScaled(v3.addScaled(this.goal.target, right, -dx * metres), up, dy * metres));
  }

  /** Scales the distance. The point under the cursor stays where it is on the screen: the ground there, or a point as far away as the target. */
  dolly(factor: number, x: number, y: number): void {
    const { held, untouched } = this;
    this.take();
    this.follow = FOLLOW_ZOOM;
    const { target, distance } = this.goal;
    const next = Math.min(2000, Math.max(0.25, distance * factor));
    if (this.turned !== null) {
      // The vehicle stays in the middle, and the view behind it.
      this.goal.distance = next;
      Object.assign(this, { held, untouched });
      return;
    }
    const applied = next / distance;
    const { right, up, forward } = this.basis();
    const metres = (2 * Math.tan(this.fov / 2) * distance * this.stepBack()) / this.height;
    const { middle } = this;
    let anchor = v3.addScaled(v3.addScaled(target, right, (x - middle.x) * metres), up, (middle.y - y) * metres);
    if (this.floor !== null && anchor[1] < this.floor) {
      // Below the ground there is nothing to zoom in on. The line of sight meets it earlier.
      const eye = v3.addScaled(v3.addScaled(v3.addScaled(target, forward, -distance * this.stepBack()), right, (this.width / 2 - middle.x) * metres), up, (middle.y - this.height / 2) * metres);
      const share = (this.floor - eye[1]) / (anchor[1] - eye[1]);
      if (share > 0 && share < 1) anchor = v3.lerp(eye, anchor, share);
    }
    this.goal.target = this.above(v3.lerp(anchor, target, applied));
    this.goal.distance = next;
  }

  /** Moves the target through the scene: +x right, +y up, +z forward along the view, in units per second of its own size. */
  fly(x: number, y: number, z: number, dt: number): void {
    this.take();
    const { right, forward } = this.basis();
    const speed = Math.max(1, this.goal.distance) * 0.9 * dt;
    this.goal.target = this.above(v3.addScaled(v3.addScaled(v3.addScaled(this.goal.target, right, x * speed), forward, z * speed), [0, 1, 0], y * speed));
  }

  /** Swings around the target until it is seen from there, the short way round. Null: that angle stays as it is. */
  lookFrom(yaw: number | null, pitch: number | null): void {
    this.take();
    this.stop();
    const { goal, now } = this;
    if (yaw !== null) goal.yaw = now.yaw + Math.atan2(Math.sin(yaw - now.yaw), Math.cos(yaw - now.yaw));
    if (pitch !== null) goal.pitch = clampPitch(pitch);
    this.glideFrom(now, GLIDE, easeInOut);
  }

  /** Glides closer, with a point of the scene in the middle. */
  focus(point: Vec3): void {
    this.take();
    this.stop();
    this.goal.target = [...point];
    this.goal.distance = Math.min(this.goal.distance, Math.max(1.5, this.goal.distance * 0.55));
    this.glideFrom(this.now, GLIDE, easeInOut);
  }

  /** The window has another shape, and the middle of the picture is elsewhere in it. */
  recentre(by: Vec3): void {
    for (const o of [this.home, this.goal, ...(this.glide ? [this.glide.from] : [])]) o.target = v3.add(o.target, by);
  }

  /** Travels along with something that moved, and so does the way home. */
  carry(by: Vec3): void {
    this.recentre(by);
    this.carried = v3.add(this.carried, by);
  }

  /**
   * Travels and turns with a vehicle for a frame. Whoever turns the view has it, and rides along looking that way. Once the vehicle goes on and
   * the hand has been off for a while, the view swings back behind it, at the distance that was chosen.
   */
  trail(by: Vec3, turn: number, moving: boolean, dt: number): void {
    const { goal, home, now, glide } = this, others = glide ? [glide.from] : [];
    for (const o of [home, goal, now, ...others]) o.target = v3.add(o.target, by);
    this.carried = v3.add(this.carried, by);
    this.turned = (this.turned ?? 0) + turn;
    home.yaw += turn;
    if (moving || this.untouched < LEAVE_ALONE) this.untouched += dt;
    if (!this.held) {
      for (const o of [goal, now, ...others]) o.yaw += turn;
    }
    if (this.untouched < LEAVE_ALONE) return;
    const soft = Math.min(1, this.untouched - LEAVE_ALONE), t = this.held ? soft * (1 - Math.exp(-RETURN * dt)) : 0;
    if (t === 0) return;
    const away = goal.yaw - home.yaw, short = Math.atan2(Math.sin(away), Math.cos(away));
    goal.yaw -= short * t;
    goal.pitch += (home.pitch - goal.pitch) * t;
    goal.target = v3.lerp(goal.target, home.target, t);
    if (Math.abs(short) + Math.abs(home.pitch - goal.pitch) + v3.distance(goal.target, home.target) / home.distance < 0.02) this.held = false;
  }

  /** Shows what the scene wants to be seen. Once somebody has taken the camera, only the way home leads there. */
  lead(view: CameraDesc): void {
    this.home = { target: [...view.target], distance: view.distance, yaw: view.yaw, pitch: view.pitch };
    if (!this.held) this.goal = copy(this.home);
  }

  update(dt: number): void {
    const decay = Math.exp(-FLING_DECAY * dt), { fling } = this;
    this.goal.yaw += fling.yaw * dt;
    this.goal.pitch = clampPitch(this.goal.pitch + fling.pitch * dt);
    if (fling.x !== 0 || fling.y !== 0) this.shift(fling.x * dt, fling.y * dt);
    this.fling = { yaw: fling.yaw * decay, pitch: fling.pitch * decay, x: fling.x * decay, y: fling.y * decay };
    if (Math.abs(fling.yaw) + Math.abs(fling.pitch) + (Math.abs(fling.x) + Math.abs(fling.y)) * TURN_RATE < 5e-3) this.stop();
    this.swayOn(dt);
    const { inset } = this;
    for (const edge of EDGES) inset.now[edge] += (inset.goal[edge] - inset.now[edge]) * (1 - Math.exp(-8 * dt));
    if (EDGES.every((edge) => Math.abs(inset.goal[edge] - inset.now[edge]) < 0.5)) inset.now = { ...inset.goal };
    if (this.glide) {
      const { from, seconds, ease } = this.glide;
      if (!this.waits) this.glide.time += dt;
      this.now = between(from, this.goal, ease(Math.min(1, this.glide.time / seconds)));
      if (this.glide.time >= seconds) this.glide = null;
    } else this.now = between(this.now, this.goal, 1 - Math.exp(-this.follow * dt));
    // Arrive rather than creep: a view that stands still does not have to be drawn again.
    const { now, goal } = this;
    const left = Math.max(v3.distance(now.target, goal.target) / goal.distance, Math.abs(now.distance / goal.distance - 1), Math.abs(now.yaw - goal.yaw), Math.abs(now.pitch - goal.pitch));
    if (left < 2e-4) this.now = copy(goal);
  }

  private swayOn(dt: number): void {
    const { sway } = this;
    this.idle += dt;
    if (!this.sways) { this.wake(); return; }
    if (this.idle < IDLE || this.glide) return;
    // Always towards the opening view first, so that many pauses do not add up to a walk around the scene.
    if (sway.amount === 0) Object.assign(sway, { time: 0, side: this.goal.yaw > this.home.yaw ? -1 : 1 });
    sway.time += dt;
    sway.amount = Math.min(1, sway.amount + dt / 6);
  }

  state(): CameraState {
    const sway = this.swayed(), yaw = this.now.yaw + sway.yaw, pitch = clampPitch(this.now.pitch + sway.pitch);
    const { middle } = this, distance = this.now.distance * this.stepBack();
    // To the side the camera moves, so that upright things stay upright. Up and down it tilts: moving would look at the scene from another height.
    const at = v3.addScaled(this.now.target, [Math.cos(yaw), 0, -Math.sin(yaw)], (this.width / 2 - middle.x) / this.pixelsPerMetre());
    const tilt = Math.atan(((this.height - 2 * middle.y) / this.height) * Math.tan(this.fov / 2));
    const towards = (angle: number): Vec3 => [Math.sin(yaw) * Math.cos(angle), Math.sin(angle), Math.cos(yaw) * Math.cos(angle)];
    const eye = v3.addScaled(at, towards(pitch), distance / Math.cos(tilt));
    const target = tilt === 0 ? at : v3.addScaled(eye, towards(Math.min(MAX_PITCH, pitch + tilt)), -distance);
    if (this.floor !== null) eye[1] = Math.max(eye[1], this.floor + 0.12);
    return { eye, target, up: [0, 1, 0], fov: this.fov };
  }

  /** Unit axes of the present view. */
  basis(): { right: Vec3; up: Vec3; forward: Vec3 } {
    const { eye, target } = this.state();
    const forward = v3.normalize(v3.sub(target, eye));
    const right = v3.normalize(v3.cross(forward, [0, 1, 0]), [1, 0, 0]);
    return { right, up: v3.cross(right, forward), forward };
  }

  /** Through a point of the canvas, in CSS pixels. */
  ray(x: number, y: number): Ray {
    const { right, up, forward } = this.basis();
    const tan = Math.tan(this.fov / 2);
    const nx = ((2 * x - this.width) / this.height) * tan, ny = (1 - (2 * y) / this.height) * tan;
    return { origin: this.state().eye, direction: v3.normalize(v3.addScaled(v3.addScaled(forward, right, nx), up, ny)) };
  }

  /** How far from the left edge a direction from the eye appears, 0..1. The way back from ray(). */
  across(direction: Vec3): number {
    const { right, forward } = this.basis();
    return 0.5 + (0.5 * v3.dot(direction, right) * this.height) / (v3.dot(direction, forward) * Math.tan(this.fov / 2) * this.width);
  }

  /** CSS pixels per metre at the target. */
  pixelsPerMetre(): number { return this.height / (2 * Math.tan(this.fov / 2) * this.now.distance * this.stepBack()); }

  /** Where the eye is, seen from the target, radians: around the vertical, and up. */
  get heading(): { yaw: number; pitch: number } {
    const sway = this.swayed();
    return { yaw: this.now.yaw + sway.yaw, pitch: clampPitch(this.now.pitch + sway.pitch) };
  }

  get focusDistance(): number { return this.now.distance * this.stepBack(); }

  /** Metres beyond which nothing can be reached by hand. The ground goes on for hundreds of kilometres. */
  get horizon(): number { return 100 + 20 * this.focusDistance; }

  /** Where the target appears on the canvas, in CSS pixels: in the middle of the free part. */
  get middle(): { x: number; y: number } {
    const { left, top, right, bottom } = this.inset.now;
    return { x: (left + this.width - right) / 2, y: (top + this.height - bottom) / 2 };
  }

  /** The same from left to right, as a share of the canvas. */
  get middleShare(): number { return this.middle.x / this.width; }

  private above(p: Vec3): Vec3 { return this.floor !== null && p[1] < this.floor ? [p[0], this.floor, p[2]] : p; }

  private stepBack(): number {
    if (this.exact) return 1;
    const { left, top, right, bottom } = this.inset.now;
    const width = Math.max(200, this.width - left - right), height = Math.max(120, this.height - top - bottom);
    return Math.max(1, (this.aspect * this.height) / width, (DESIGN_HEIGHT * this.height) / height);
  }
}

const clampPitch = (p: number): number => Math.min(MAX_PITCH, Math.max(MIN_PITCH, p));
