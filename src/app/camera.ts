// The camera: orbits a target, follows its goals smoothly, and keeps turning a little when let go.
import type { CameraDesc, Vec3 } from '../scene/types.ts';
import type { CameraState } from '../render/types.ts';
import * as v3 from '../math/vec.ts';

const DEFAULT_FOV = 0.72;
/** Scenes are framed for this aspect ratio. Narrower windows step back so that the width still fits. */
const DESIGN_ASPECT = 1.45;
const MAX_PITCH = 1.54;
const MIN_PITCH = -0.6;
/** Per second: how fast the view closes in on its goal, and how fast a flick dies down. */
const FOLLOW = 18;
const FLING_DECAY = 5;

interface Orbit { target: Vec3; distance: number; yaw: number; pitch: number }
export interface Ray { origin: Vec3; direction: Vec3 }

const copy = (o: Orbit): Orbit => ({ ...o, target: [...o.target] });

export class OrbitCamera {
  /** Lowest height the eye may sink to. */
  floor: number | null = null;
  private home: Orbit = { target: [0, 1, 0], distance: 10, yaw: 0, pitch: 0.3 };
  private goal = copy(this.home);
  private now = copy(this.home);
  private fov = DEFAULT_FOV;
  private exact = false;
  private fling = { yaw: 0, pitch: 0 };
  /** Canvas size in CSS pixels. */
  private width = 1;
  private height = 1;
  /** Pixels at the right edge that a panel covers. */
  private inset = { goal: 0, now: 0 };

  /** Centres the view in what a panel of this width leaves free. */
  setInset(pixels: number): void { this.inset.goal = pixels; }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
  }

  /** Jumps to a scene's opening view. `exact`: the view has been fitted to this window already. */
  frame(desc: CameraDesc, exact = false): void {
    this.exact = exact;
    const { target, distance, yaw, pitch } = desc;
    this.home = { target: [...target], distance, yaw, pitch };
    this.fov = desc.fov ?? DEFAULT_FOV;
    this.goal = copy(this.home);
    this.now = copy(this.home);
    this.inset.now = this.inset.goal;
    this.fling = { yaw: 0, pitch: 0 };
  }

  /** Glides back to the opening view, the short way round. */
  reset(): void {
    this.goal = copy(this.home);
    this.goal.yaw += Math.round((this.now.yaw - this.home.yaw) / (2 * Math.PI)) * 2 * Math.PI;
    this.fling = { yaw: 0, pitch: 0 };
  }

  /** The current goal, for links that restore the view. */
  describe(): CameraDesc { return { ...copy(this.goal) }; }

  /** Goes to a described view without making it the scene's own. */
  jump(desc: CameraDesc): void {
    this.goal = { target: [...desc.target], distance: desc.distance, yaw: desc.yaw, pitch: desc.pitch };
    this.now = copy(this.goal);
  }

  /** Drag by CSS pixels. */
  orbit(dx: number, dy: number): void {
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
    const { right, up } = this.basis();
    const metres = 1 / this.pixelsPerMetre();
    this.goal.target = v3.addScaled(v3.addScaled(this.goal.target, right, -dx * metres), up, dy * metres);
  }

  /** Scales the distance. The point under the cursor stays where it is on the screen. */
  dolly(factor: number, x: number, y: number): void {
    const next = Math.min(2000, Math.max(0.25, this.goal.distance * factor));
    const applied = next / this.goal.distance;
    const { right, up } = this.basis();
    const metres = (2 * Math.tan(this.fov / 2) * this.goal.distance * this.stepBack()) / this.height;
    const px = (x - (this.width - this.inset.now) / 2) * metres, py = (this.height / 2 - y) * metres;
    this.goal.target = v3.addScaled(v3.addScaled(this.goal.target, right, px * (1 - applied)), up, py * (1 - applied));
    this.goal.distance = next;
  }

  /** Moves the target through the scene: +x right, +y up, +z forward along the view, in units per second of its own size. */
  fly(x: number, y: number, z: number, dt: number): void {
    const { right, forward } = this.basis();
    const speed = Math.max(1, this.goal.distance) * 0.9 * dt;
    this.goal.target = v3.addScaled(v3.addScaled(v3.addScaled(this.goal.target, right, x * speed), forward, z * speed), [0, 1, 0], y * speed);
  }

  focus(point: Vec3): void {
    this.goal.target = [...point];
    this.goal.distance = Math.min(this.goal.distance, Math.max(1.5, this.goal.distance * 0.55));
  }

  /** Travels along with something that moved. */
  carry(by: Vec3): void { this.goal.target = v3.add(this.goal.target, by); }

  update(dt: number): void {
    const decay = Math.exp(-FLING_DECAY * dt);
    this.goal.yaw += this.fling.yaw * dt;
    this.goal.pitch = clampPitch(this.goal.pitch + this.fling.pitch * dt);
    this.fling.yaw *= decay;
    this.fling.pitch *= decay;
    if (Math.abs(this.fling.yaw) + Math.abs(this.fling.pitch) < 5e-3) this.fling = { yaw: 0, pitch: 0 };
    const t = 1 - Math.exp(-FOLLOW * dt);
    this.inset.now += (this.inset.goal - this.inset.now) * (1 - Math.exp(-8 * dt));
    if (Math.abs(this.inset.goal - this.inset.now) < 0.5) this.inset.now = this.inset.goal;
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
    // Moving the camera to the right moves the scene to the left, out from under the panel.
    const target = v3.addScaled(this.now.target, [Math.cos(yaw), 0, -Math.sin(yaw)], this.inset.now / 2 / this.pixelsPerMetre());
    const eye = v3.addScaled(target, [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)], this.now.distance * this.stepBack());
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

  private stepBack(): number {
    if (this.exact) return 1;
    return Math.max(1, (DESIGN_ASPECT * this.height) / Math.max(200, this.width - this.inset.now));
  }
}

const clampPitch = (p: number): number => Math.min(MAX_PITCH, Math.max(MIN_PITCH, p));
