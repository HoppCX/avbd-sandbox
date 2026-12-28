// The camera: orbits a target, follows its goals smoothly, and keeps turning a little when let go.
import type { CameraDesc, Vec3 } from '../scene/types.ts';
import type { CameraState } from '../render/types.ts';
import * as v3 from '../math/vec.ts';

export const DEFAULT_FOV = 0.72;
/** Scenes are framed for this aspect ratio, with a margin above and below. Where less than that is free, the view steps back until it fits. */
export const DESIGN_ASPECT = 1.45;
const DESIGN_HEIGHT = 0.8;
const MAX_PITCH = 1.54;
const MIN_PITCH = -0.6;
/** Per second: how fast the view closes in on its goal, and how fast a flick dies down. */
const FOLLOW = 18;
const FLING_DECAY = 5;

interface Orbit { target: Vec3; distance: number; yaw: number; pitch: number }
export interface Ray { origin: Vec3; direction: Vec3 }
/** CSS pixels that panels cover along each edge of the canvas. */
export interface Insets { left: number; top: number; right: number; bottom: number }

const NOTHING: Readonly<Insets> = { left: 0, top: 0, right: 0, bottom: 0 };
const EDGES = ['left', 'top', 'right', 'bottom'] as const;

const copy = (o: Orbit): Orbit => ({ ...o, target: [...o.target] });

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
  private fling = { yaw: 0, pitch: 0 };
  /** Canvas size in CSS pixels. */
  private width = 1;
  private height = 1;
  private inset = { goal: { ...NOTHING }, now: { ...NOTHING } };
  /** How far the view has travelled with something since its scene was framed. */
  private carried: Vec3 = [0, 0, 0];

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
    this.fling = { yaw: 0, pitch: 0 };
    this.carried = [0, 0, 0];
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
    for (const o of [this.home, this.goal, this.now]) o.target = v3.add(o.target, back);
    this.carried = [0, 0, 0];
  }

  /** Whether the person has left the opening view far enough to want help with finding the way back. */
  get strayed(): boolean {
    const { goal, home } = this;
    const turned = Math.abs(goal.yaw - home.yaw) % (2 * Math.PI);
    return v3.distance(goal.target, home.target) > 0.15 * home.distance || Math.abs(Math.log(goal.distance / home.distance)) > 0.25
      || Math.min(turned, 2 * Math.PI - turned) > 0.35 || Math.abs(goal.pitch - home.pitch) > 0.35;
  }

  /** Glides back to the opening view, the short way round, or to the action where the scene leads the camera. */
  reset(): void {
    this.held = false;
    this.goal = copy(this.home);
    this.goal.yaw += Math.round((this.now.yaw - this.home.yaw) / (2 * Math.PI)) * 2 * Math.PI;
    this.fling = { yaw: 0, pitch: 0 };
  }

  /** The current goal, for links that restore the view. They start the scene anew, so a ride does not count. */
  describe(): CameraDesc { return { ...this.goal, target: v3.sub(this.goal.target, this.carried) }; }

  /** Goes to a described view without making it the scene's own. */
  jump(desc: CameraDesc): void {
    this.held = true;
    this.goal = { target: [...desc.target], distance: desc.distance, yaw: desc.yaw, pitch: desc.pitch };
    this.now = copy(this.goal);
  }

  /** Drag by CSS pixels. */
  orbit(dx: number, dy: number): void {
    this.held = true;
    const rate = 0.0055;
    this.goal.yaw -= dx * rate;
    this.goal.pitch = clampPitch(this.goal.pitch + dy * rate);
    this.fling = { yaw: 0, pitch: 0 };
  }

  /** Let go of an orbit drag that was moving at this many pixels per second. */
  release(vx: number, vy: number): void {
    this.fling = { yaw: -vx * 0.0055 * 0.5, pitch: vy * 0.0055 * 0.35 };
  }

  /** Moves the scene with the cursor, as if held at the depth of the target. */
  pan(dx: number, dy: number): void {
    this.held = true;
    const { right, up } = this.basis();
    const metres = 1 / this.pixelsPerMetre();
    this.goal.target = this.above(v3.addScaled(v3.addScaled(this.goal.target, right, -dx * metres), up, dy * metres));
  }

  /** Scales the distance. The point under the cursor stays where it is on the screen: the ground there, or a point as far away as the target. */
  dolly(factor: number, x: number, y: number): void {
    this.held = true;
    const { target, distance } = this.goal;
    const next = Math.min(2000, Math.max(0.25, distance * factor));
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
    this.held = true;
    const { right, forward } = this.basis();
    const speed = Math.max(1, this.goal.distance) * 0.9 * dt;
    this.goal.target = this.above(v3.addScaled(v3.addScaled(v3.addScaled(this.goal.target, right, x * speed), forward, z * speed), [0, 1, 0], y * speed));
  }

  focus(point: Vec3): void {
    this.held = true;
    this.goal.target = [...point];
    this.goal.distance = Math.min(this.goal.distance, Math.max(1.5, this.goal.distance * 0.55));
  }

  /** Travels along with something that moved, and so does the way home. */
  carry(by: Vec3): void {
    for (const o of [this.home, this.goal]) o.target = v3.add(o.target, by);
    this.carried = v3.add(this.carried, by);
  }

  /** Shows what the scene wants to be seen. Once somebody has taken the camera, only the way home leads there. */
  lead(view: CameraDesc): void {
    this.home = { target: [...view.target], distance: view.distance, yaw: view.yaw, pitch: view.pitch };
    if (!this.held) this.goal = copy(this.home);
  }

  update(dt: number): void {
    const decay = Math.exp(-FLING_DECAY * dt);
    this.goal.yaw += this.fling.yaw * dt;
    this.goal.pitch = clampPitch(this.goal.pitch + this.fling.pitch * dt);
    this.fling.yaw *= decay;
    this.fling.pitch *= decay;
    if (Math.abs(this.fling.yaw) + Math.abs(this.fling.pitch) < 5e-3) this.fling = { yaw: 0, pitch: 0 };
    const t = 1 - Math.exp(-FOLLOW * dt);
    const { inset } = this;
    for (const edge of EDGES) inset.now[edge] += (inset.goal[edge] - inset.now[edge]) * (1 - Math.exp(-8 * dt));
    if (EDGES.every((edge) => Math.abs(inset.goal[edge] - inset.now[edge]) < 0.5)) inset.now = { ...inset.goal };
    const mix = (a: number, b: number): number => a + (b - a) * t;
    this.now = {
      target: v3.lerp(this.now.target, this.goal.target, t), distance: Math.exp(mix(Math.log(this.now.distance), Math.log(this.goal.distance))),
      yaw: mix(this.now.yaw, this.goal.yaw), pitch: mix(this.now.pitch, this.goal.pitch),
    };
    // Arrive rather than creep: a view that stands still does not have to be drawn again.
    const { now, goal } = this;
    const left = Math.max(v3.distance(now.target, goal.target) / goal.distance, Math.abs(now.distance / goal.distance - 1), Math.abs(now.yaw - goal.yaw), Math.abs(now.pitch - goal.pitch));
    if (left < 2e-4) this.now = copy(goal);
  }

  state(): CameraState {
    const { yaw, pitch } = this.now;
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

  /** CSS pixels per metre at the target. */
  pixelsPerMetre(): number { return this.height / (2 * Math.tan(this.fov / 2) * this.now.distance * this.stepBack()); }

  get focusDistance(): number { return this.now.distance * this.stepBack(); }

  /** Where the target appears on the canvas, in CSS pixels: in the middle of the free part. */
  get middle(): { x: number; y: number } {
    const { left, top, right, bottom } = this.inset.now;
    return { x: (left + this.width - right) / 2, y: (top + this.height - bottom) / 2 };
  }

  private above(p: Vec3): Vec3 { return this.floor !== null && p[1] < this.floor ? [p[0], this.floor, p[2]] : p; }

  private stepBack(): number {
    if (this.exact) return 1;
    const { left, top, right, bottom } = this.inset.now;
    const width = Math.max(200, this.width - left - right), height = Math.max(120, this.height - top - bottom);
    return Math.max(1, (this.aspect * this.height) / width, (DESIGN_HEIGHT * this.height) / height);
  }
}

const clampPitch = (p: number): number => Math.min(MAX_PITCH, Math.max(MIN_PITCH, p));
