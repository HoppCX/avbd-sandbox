import type { SceneDesc, Vec3 } from '../scene/types.ts';
import { realArray, type Precision, type RealArray } from './linalg.ts';

export const DYNAMIC = 1;
export const KINEMATIC = 2;
export const PARTICLE = 4;

/** Flat body state shared by the CPU solvers. Index i occupies [3 i, 3 i + 3) or [4 i, 4 i + 4). */
export class Bodies {
  readonly count: number;
  /** Current iterate: centre of mass and orientation (xyzw). */
  readonly x: RealArray;
  readonly q: RealArray;
  /** State at the start of the step, x^t. */
  readonly xt: RealArray;
  readonly qt: RealArray;
  /** World-space velocities. */
  readonly v: RealArray;
  readonly w: RealArray;
  /** Linear velocity one step earlier, for the adaptive initial guess. */
  readonly vPrev: RealArray;
  /** Zero for static and kinematic bodies. */
  readonly mass: RealArray;
  readonly invMass: RealArray;
  /** Principal moments; zero for particles and for bodies the solver does not move. */
  readonly inertia: RealArray;
  /** Mean principal moment, 0 when the body does not rotate. */
  readonly meanInertia: RealArray;
  readonly gravityScale: RealArray;
  readonly flags: Uint8Array;
  /** Radius of a sphere about the centre of mass that holds every collider. */
  readonly reach: RealArray;

  constructor(scene: SceneDesc, precision: Precision) {
    const n = (this.count = scene.bodies.length);
    const make = (stride: number): RealArray => realArray(precision, stride * n);
    this.x = make(3);
    this.q = make(4);
    this.xt = make(3);
    this.qt = make(4);
    this.v = make(3);
    this.w = make(3);
    this.vPrev = make(3);
    this.mass = make(1);
    this.invMass = make(1);
    this.inertia = make(3);
    this.meanInertia = make(1);
    this.gravityScale = make(1);
    this.reach = make(1);
    this.flags = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const b = scene.bodies[i];
      const dynamic = b.motion === 'dynamic';
      const particle = b.inertia[0] === 0 && b.inertia[1] === 0 && b.inertia[2] === 0;
      if (dynamic && !(b.mass > 0)) throw new Error(`body ${i}: a dynamic body needs a positive mass`);
      this.flags[i] = (dynamic ? DYNAMIC : 0) | (b.motion === 'kinematic' ? KINEMATIC : 0) | (particle ? PARTICLE : 0);
      this.x.set(b.pos, 3 * i);
      this.xt.set(b.pos, 3 * i);
      this.q.set(b.rot, 4 * i);
      this.qt.set(b.rot, 4 * i);
      if (b.motion !== 'static') {
        this.v.set(b.linVel, 3 * i);
        this.vPrev.set(b.linVel, 3 * i);
        if (!particle || !dynamic) this.w.set(b.angVel, 3 * i);
      }
      this.gravityScale[i] = b.gravityScale;
      if (dynamic) {
        this.mass[i] = b.mass;
        this.invMass[i] = 1 / b.mass;
        this.inertia.set(b.inertia, 3 * i);
        this.meanInertia[i] = (b.inertia[0] + b.inertia[1] + b.inertia[2]) / 3;
      }
    }
  }

  position(i: number): Vec3 {
    return [this.x[3 * i], this.x[3 * i + 1], this.x[3 * i + 2]];
  }
}
