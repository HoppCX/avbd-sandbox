// Drives the machines of the catalogue as a visitor does, on the CPU solver: what their scripts ask for is done here as the application does it on the GPU.
import { ContactSet, SOLID_BOX, SOLID_CAPSULE, SOLID_SPHERE, collide, type Solid } from '../src/cpu/collide.ts';
import { CpuWorld } from '../src/cpu/world.ts';
import * as mat3 from '../src/math/mat3.ts';
import * as quat from '../src/math/quat.ts';
import * as v3 from '../src/math/vec.ts';
import type { GripSpec, Hold, Quat, SceneDesc, SceneRuntime, SolverParams, Vec3 } from '../src/scene/types.ts';

export interface Sticks { x?: number; y?: number; rx?: number; ry?: number; action?: boolean }

const KIND = { box: SOLID_BOX, sphere: SOLID_SPHERE, capsule: SOLID_CAPSULE } as const;

export class Driver {
  readonly world: CpuWorld;
  readonly scene: SceneDesc;
  /** The largest error of any joint, rope or rod so far, metres. */
  worstJoint = 0;

  constructor(scene: SceneDesc, params: Partial<SolverParams> = {}) {
    this.scene = scene;
    this.world = new CpuWorld(scene, params, { order: 'color' });
  }

  pos(body: number): Vec3 { return [...this.world.bodies.x.subarray(3 * body, 3 * body + 3)] as Vec3; }
  rot(body: number): Quat { return [...this.world.bodies.q.subarray(4 * body, 4 * body + 4)] as Quat; }
  vel(body: number): Vec3 { return [...this.world.bodies.v.subarray(3 * body, 3 * body + 3)] as Vec3; }
  spin(body: number): Vec3 { return [...this.world.bodies.w.subarray(3 * body, 3 * body + 3)] as Vec3; }
  /** Where a direction that the body had when it was built points now. */
  way(body: number, built: Vec3): Vec3 { return quat.rotate(this.rot(body), quat.rotateInv(this.scene.bodies[body]!.rot, built)); }
  /** Where a world point of the body as it was built is now. */
  point(body: number, built: Vec3): Vec3 {
    const b = this.scene.bodies[body]!;
    return v3.add(this.pos(body), quat.rotate(this.rot(body), quat.rotateInv(b.rot, v3.sub(built, b.pos))));
  }

  /** Runs for so many seconds with the sticks held like this. `each`: called after every tick. */
  drive(seconds: number, { x = 0, y = 0, rx = 0, ry = 0, action = false }: Sticks = {}, each?: (tick: number) => void): void {
    const { scene, world } = this, dt = world.params.dt;
    for (let i = Math.round(seconds / dt); i > 0; i--) {
      const runtime: SceneRuntime = {
        tick: world.tick, time: world.tick * dt, input: { x, y, action, right: { x: rx, y: ry } },
        ...(scene.follow !== undefined && { watched: new Map([[scene.follow, this.pos(scene.follow)]]) }),
        setMotorSpeed: (joint, speed) => world.setMotorSpeed(joint, speed), setBodyVelocity: (b, v, w) => world.setBodyVelocity(b, v, w),
        setReelSpeed: (spring, speed) => world.setReelSpeed(spring, speed),
        grip: (hold, holder, spec) => this.grip(hold, holder, spec), release: (hold) => this.release(hold),
        spawn: () => {}, field: () => {},
      };
      scene.update?.(runtime);
      world.step();
      this.worstJoint = Math.max(this.worstJoint, world.jointError().max);
      each?.(world.tick);
    }
  }

  private grip(hold: Hold, holder: number, { at, direction, reach, strength }: GripSpec): void {
    if (hold.joint >= 0) {
      if (this.world.isJointBroken(hold.joint)) Object.assign(hold, { body: -1, joint: -1 });
      return;
    }
    const turn = this.rot(holder), face = v3.add(this.pos(holder), quat.rotate(turn, at)), along = quat.rotate(turn, direction);
    // Instead of a ray: a small ball in front of the face, moved outwards until it meets something.
    for (let d = 0; d <= reach; d += 0.01) {
      const body = this.touching(v3.addScaled(face, along, d), 0.01, holder);
      if (body < 0) continue;
      Object.assign(hold, { body, joint: this.world.weld(holder, body, face, strength) });
      return;
    }
  }

  private release(hold: Hold): void {
    if (hold.joint >= 0) this.world.unweld(hold.joint);
    Object.assign(hold, { body: -1, joint: -1 });
  }

  private touching(at: Vec3, radius: number, except: number): number {
    const ball: Solid = { kind: SOLID_SPHERE, p: Float64Array.from(at), R: Float64Array.from(mat3.fromQuat([0, 0, 0, 1])), half: new Float64Array(3), radius };
    const set = new ContactSet();
    for (const c of this.scene.colliders) {
      const { shape: s } = c;
      if (c.body === except || this.scene.bodies[c.body]!.motion !== 'dynamic' || !(s.type in KIND)) continue;
      const turn = this.rot(c.body), solid: Solid = {
        kind: KIND[s.type as keyof typeof KIND], p: Float64Array.from(v3.add(this.pos(c.body), quat.rotate(turn, c.pos))), R: Float64Array.from(mat3.fromQuat(quat.mul(turn, c.rot))),
        half: Float64Array.from(s.type === 'box' ? s.half : [0, s.type === 'capsule' ? s.halfLength : 0, 0]), radius: s.type === 'sphere' || s.type === 'capsule' ? s.radius : 0,
      };
      if (v3.distance(at, [...solid.p] as Vec3) > Math.hypot(...solid.half) + solid.radius + 2 * radius) continue;
      if (collide(solid, ball, 0, set) > 0) return c.body;
    }
    return -1;
  }
}
