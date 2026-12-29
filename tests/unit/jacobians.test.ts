// Every constraint function of the solver, differentiated through the pose update it is used with (Eq. 20 and 21), against the Jacobian
// and the geometric stiffness (Sec. 3.5) that the solver assembles. Poses are drawn from all of SO(3), not only near the solution.
import { describe, expect, it } from 'vitest';
import { CONTACT_STRIDE, KN, KT, LAMBDA, type Manifold, STICK } from '../../src/cpu/contacts.ts';
import { changeTurn, leftJacobian } from '../../src/cpu/linalg.ts';
import { CpuWorld } from '../../src/cpu/world.ts';
import * as Q from '../../src/math/quat.ts';
import { createRng } from '../../src/math/rng.ts';
import * as V from '../../src/math/vec.ts';
import type { AngularMode, BendDesc, JointDesc, Quat, SceneDesc, SpringDesc, Vec3 } from '../../src/scene/types.ts';
import { addBody, addBox, addJoint, addSpring, addTet, emptyScene } from './avbd-scenes.ts';

/** The parts of the solver, most of them private, that evaluate rows and add them to one body's system. */
interface Solver {
  bodies: CpuWorld['bodies'];
  dr: Float64Array;
  scene: SceneDesc;
  joints: { k: Float64Array; lambda: Float64Array; c0: Float64Array; offset: Float64Array }[];
  springs: { k: number; lambda: number }[];
  bends: BendDesc[];
  tets: { k: number; volume: number; g: ArrayLike<number> }[];
  contacts: { manifolds: Manifold[]; count: number };
  H: Float64Array;
  f: Float64Array;
  rowOn: Uint8Array;
  rowC: Float64Array;
  rowLin: Float64Array;
  rowAngA: Float64Array;
  rowAngB: Float64Array;
  contactC: Float64Array;
  evalJoint(j: unknown): void;
  evalSpring(s: unknown): number;
  evalTet(t: unknown): number;
  evalContact(m: Manifold, o: number, alpha: number): void;
  refresh(i: number): void;
  addJoint(j: unknown, i: number, rigid: boolean): void;
  addSpring(s: unknown, i: number, rigid: boolean): void;
  addBend(b: unknown, i: number): void;
  addTet(t: unknown, i: number): void;
  addManifold(m: Manifold, i: number, rigid: boolean): void;
}

/** A world that has taken one step without iterations or gravity, so x^t, the units and the contacts exist but nothing has moved. */
function prepare(scene: SceneDesc): Solver {
  const w = new CpuWorld(scene, { gravity: [0, 0, 0], iterations: 0, angularDamping: 0 });
  w.step();
  return w as unknown as Solver;
}

const rng = createRng(20);
const vec = (s = 1): Vec3 => [s * rng.gauss(), s * rng.gauss(), s * rng.gauss()];
const rotation = (): Quat => Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);

/** Calls `read` with one degree of freedom moved by `e` the way the solver moves bodies, and puts the body back. */
function moved<T>(w: Solver, body: number, steps: readonly (readonly [dof: number, e: number])[], read: () => T): T {
  const { x, q } = w.bodies;
  const old = [...x.slice(3 * body, 3 * body + 3), ...q.slice(4 * body, 4 * body + 4)];
  const turn: Vec3 = [0, 0, 0];
  for (const [dof, e] of steps) {
    if (dof < 3) x[3 * body + dof]! += e;
    else turn[dof - 3]! += e;
  }
  const at = old.slice(3) as Quat;
  // Contacts are functions of the rotation vector of the step, which is zero here.
  w.dr.set(turn, 3 * body);
  // Eq. 21: q + dw = normalize(q + 1/2 (0, dw) q)
  const spin = Q.mul([...turn, 0], at);
  q.set(Q.normalize(at.map((c, i) => c + 0.5 * spin[i]!) as Quat), 4 * body);
  const out = read();
  x.set(old.slice(0, 3), 3 * body);
  q.set(at, 4 * body);
  w.dr.fill(0, 3 * body, 3 * body + 3);
  return out;
}

const E = 1e-6;
const gradient = (w: Solver, body: number, read: () => number): number[] =>
  [0, 1, 2, 3, 4, 5].map((dof) => (moved(w, body, [[dof, E]], read) - moved(w, body, [[dof, -E]], read)) / (2 * E));

/** Second derivatives with respect to three degrees of freedom of one body, starting at `from`. */
function hessian(w: Solver, body: number, from: number, read: () => number): number[][] {
  const e = 1e-4;
  const at = (i: number, a: number, j: number, b: number): number => moved(w, body, [[from + i, a * e], [from + j, b * e]], read);
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => (at(i, 1, j, 1) - at(i, 1, j, -1) - at(i, -1, j, 1) + at(i, -1, j, -1)) / (4 * e * e)));
}
const columnNorms = (m: number[][]): number[] => [0, 1, 2].map((c) => Math.hypot(m[0]![c]!, m[1]![c]!, m[2]![c]!));

function expectClose(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance: number, what: string): void {
  for (let i = 0; i < expected.length; i++) {
    expect(Math.abs(actual[i]! - expected[i]!), `${what}[${i}]: ${actual[i]} against ${expected[i]}`).toBeLessThan(tolerance);
  }
}

/** Two bodies in random poses and a joint whose frame B is turned by `relative` against frame A. */
function jointWorld(angular: AngularMode, relative: Quat, extra: Partial<JointDesc> = {}): Solver {
  const scene = emptyScene();
  const [qa, frameA, frameB] = [rotation(), rotation(), rotation()];
  const qb = Q.normalize(Q.mul(Q.mul(Q.mul(qa, frameA), relative), Q.conj(frameB)));
  for (const rot of [qa, qb]) addBody(scene, { pos: vec(), rot, inertia: [1, 2, 2.5] });
  addJoint(scene, 0, 1, vec(), vec(), { angular, frameA, frameB, ...extra });
  return prepare(scene);
}

/** B's x axis swung by `swing` about an axis in the y-z plane at `azimuth`, after a twist about x. */
const swingTwist = (swing: number, azimuth: number, twist: number): Quat =>
  Q.mul(Q.fromAxisAngle([0, Math.cos(azimuth), Math.sin(azimuth)], swing), Q.fromAxisAngle([1, 0, 0], twist));

function rowsOf(w: Solver): { on: number[]; C: number[]; J: [number[], number[]] } {
  w.evalJoint(w.joints[0]);
  const J = (body: 0 | 1): number[] =>
    Array.from({ length: 7 }, (_, r) => [
      ...[0, 1, 2].map((c) => (r < 3 ? (body ? -1 : 1) * w.rowLin[3 * r + c]! : 0)),
      ...(body ? w.rowAngB : w.rowAngA).slice(3 * r, 3 * r + 3),
    ]).flat();
  return { on: [...w.rowOn], C: [...w.rowC], J: [J(0), J(1)] };
}

/** Largest difference between the Jacobian of row r and finite differences, for both bodies. Angles may wrap in between. */
function jacobianError(w: Solver, r: number): number {
  const { J } = rowsOf(w);
  let worst = 0;
  for (const body of [0, 1] as const) {
    for (let dof = 0; dof < 6; dof++) {
      const C = (sign: number): number => moved(w, body, [[dof, sign * E]], () => rowsOf(w).C[r]!);
      let dC = C(1) - C(-1);
      dC -= 2 * Math.PI * Math.round(dC / (2 * Math.PI));
      worst = Math.max(worst, Math.abs(dC / (2 * E) - J[body][6 * r + dof]!));
    }
  }
  return worst;
}

const HINGE: AngularMode = { type: 'hinge', limit: [-0.4, 0.9], motor: { speed: 1, maxTorque: 1 } };
const CONE: AngularMode = { type: 'cone', swing: 0.5, twist: [-0.3, 0.3] };

describe('joint rows at arbitrary poses', () => {
  it('linear rows, slider limit included, are exact', () => {
    for (let n = 0; n < 40; n++) {
      const w = jointWorld({ type: 'free' }, rotation(), n % 2 ? { linear: [false, true, true], sliderLimit: [-1, 1] } : {});
      expect(rowsOf(w).on.slice(0, 3)).toEqual([1, 1, 1]);
      for (let r = 0; r < 3; r++) expect(jacobianError(w, r)).toBeLessThan(1e-7);
    }
  });

  it('hinge limit and motor are exact at any twist while the axes are up to 2.6 rad apart', () => {
    for (let n = 0; n < 60; n++) {
      const w = jointWorld(HINGE, swingTwist(rng.range(0, 2.6), rng.range(-3, 3), rng.range(-Math.PI, Math.PI)));
      for (const r of [3, 6]) expect(jacobianError(w, r)).toBeLessThan(1e-7);
    }
  });

  it('cone twist and swing are exact from aligned axes up to 2.55 rad', () => {
    for (const swing of [0, 1e-9, 1e-7, 1e-5, 1e-3, 0.1, 1, Math.PI / 2, 2, 2.55]) {
      for (let n = 0; n < 12; n++) {
        const w = jointWorld(CONE, swingTwist(swing, rng.range(-3, 3), rng.range(-3, 3)));
        const { C } = rowsOf(w);
        expect(Math.hypot(C[4]!, C[5]!)).toBeCloseTo(swing, 7);
        // Aligned to within 1e-6 the tilt is taken as x_A x x_B, whose Jacobian is right to first order.
        for (const r of [3, 4, 5]) expect(jacobianError(w, r), `swing ${swing}, row ${r}`).toBeLessThan(2e-6);
      }
    }
  });

  it('stays finite, bounded and in the right direction where the axes of a cone are opposite', () => {
    for (const swing of [2.8, 3, 3.1, Math.PI - 1e-4, Math.PI - 1e-8, Math.PI]) {
      for (let n = 0; n < 12; n++) {
        const w = jointWorld(CONE, swingTwist(swing, rng.range(-3, 3), rng.range(-3, 3)));
        const { C, J } = rowsOf(w);
        expect(Math.hypot(C[4]!, C[5]!)).toBeCloseTo(swing, 6);
        const row = (r: number): Vec3 => J[1].slice(6 * r + 3, 6 * r + 6) as Vec3;
        for (const r of [3, 4, 5]) expect(V.length(row(r))).toBeLessThan(6.5);
        // Turning B along the tilt changes its size one to one, whatever happens to its direction.
        const along = V.scale(V.add(V.scale(row(4), C[4]!), V.scale(row(5), C[5]!)), 1 / swing);
        expect(V.length(along)).toBeCloseTo(1, 6);
      }
    }
  });

  it('twist passes the wrap without a jump in its Jacobian and stays within half a turn of the middle of its range', () => {
    for (const range of [[-0.3, 0.3], [2, 4], [-9, -7]] as [number, number][]) {
      const middle = (range[0] + range[1]) / 2;
      for (const side of [-1e-3, -E / 2, E / 2, 1e-3]) {
        const w = jointWorld({ type: 'cone', swing: 1, twist: range }, swingTwist(0.4, 1, middle + Math.PI + side));
        const { C } = rowsOf(w);
        expect(Math.abs(C[3]! + w.joints[0]!.offset[3]! - middle)).toBeLessThanOrEqual(Math.PI + 1e-9);
        expect(jacobianError(w, 3)).toBeLessThan(1e-7);
      }
    }
  });

  it('does not depend on the sign of a quaternion', () => {
    for (const angular of [{ type: 'fixed' }, HINGE, CONE] as AngularMode[]) {
      for (let n = 0; n < 10; n++) {
        const w = jointWorld(angular, rotation());
        const before = rowsOf(w);
        for (const body of [0, 1]) {
          for (let c = 0; c < 4; c++) w.bodies.q[4 * body + c]! *= -1;
          const after = rowsOf(w);
          expectClose(after.C, before.C, 1e-12, 'C');
          expectClose([...after.J[0], ...after.J[1]], [...before.J[0], ...before.J[1]], 1e-12, 'J');
        }
      }
    }
  });

  // These two use the Jacobian at zero error on purpose: it keeps the block constant while the error is being removed.
  it('weld: the exact Jacobian is w a_i + a_i x e / 2, the solver uses its value a_i at e = 0', () => {
    for (let n = 0; n < 40; n++) {
      const angle = rng.range(0, 3);
      const w = jointWorld({ type: 'fixed' }, Q.fromRotationVector(V.scale(V.normalize(vec()), angle)));
      const { C, J } = rowsOf(w);
      const axes = [3, 4, 5].map((r) => J[0].slice(6 * r + 3, 6 * r + 6) as Vec3);
      const e = axes.reduce<Vec3>((sum, a, i) => V.addScaled(sum, a, C[3 + i]!), [0, 0, 0]);
      expect(V.length(e)).toBeCloseTo(2 * Math.sin(angle / 2), 9);
      axes.forEach((a, i) => {
        const exact = V.addScaled(V.scale(a, Math.cos(angle / 2)), V.cross(a, e), 0.5);
        const fd = (body: number): number[] => gradient(w, body, () => rowsOf(w).C[3 + i]!).slice(3);
        expectClose(fd(0), exact, 1e-7, 'A');
        expectClose(fd(1), V.scale(exact, -1), 1e-7, 'B');
        // So the error of the constant Jacobian is at most half the rotation that is left to remove.
        expect(V.length(V.sub(exact, a))).toBeLessThanOrEqual(angle / 2 + 1e-9);
      });
    }
  });

  it('hinge alignment: the exact Jacobians are a_z x x_B and x_B x a_y, the solver uses a_y and a_z', () => {
    for (let n = 0; n < 40; n++) {
      const tilt = rng.range(0, 1.5);
      const w = jointWorld({ type: 'hinge' }, swingTwist(tilt, rng.range(-3, 3), rng.range(-3, 3)));
      const { J } = rowsOf(w);
      const [ay, az] = [4, 5].map((r) => J[0].slice(6 * r + 3, 6 * r + 6) as Vec3) as [Vec3, Vec3];
      const { frameB } = w.scene.joints[0]!;
      const xB = Q.rotate(Q.mul(w.bodies.q.slice(4, 8) as unknown as Quat, frameB), [1, 0, 0]);
      [V.cross(az, xB), V.cross(xB, ay)].forEach((exact, i) => {
        expectClose(gradient(w, 0, () => rowsOf(w).C[4 + i]!).slice(3), exact, 1e-7, 'A');
        expect(V.length(V.sub(exact, [ay, az][i]!))).toBeLessThanOrEqual(2 * Math.sin(tilt / 2) + 1e-9);
      });
    }
  });
});

/** f and H of one body with only one kind of row added. */
function assembled(w: Solver, add: () => void): { f: number[]; diagonal: number[]; H: number[] } {
  w.f.fill(0);
  w.H.fill(0);
  add();
  return { f: [...w.f], H: [...w.H], diagonal: [0, 7, 14, 21, 28, 35].map((i) => w.H[i]!) };
}

describe('rotation vector', () => {
  it('leftJacobian is the turn of a body per change of its rotation vector', () => {
    const J = new Float64Array(9);
    for (let n = 0; n < 40; n++) {
      const r = vec(n % 4 === 0 ? 1e-4 : 1.5);
      leftJacobian(...r, J);
      for (let c = 0; c < 3; c++) {
        const at = (e: number): Quat => Q.fromRotationVector(r.map((v, k) => (k === c ? v + e : v)) as Vec3);
        const turn = Q.toRotationVector(Q.mul(at(E), Q.conj(at(-E)))).map((v) => v / (2 * E));
        expectClose([J[c]!, J[3 + c]!, J[6 + c]!], turn, 1e-6, `column ${c}`);
      }
    }
  });

  it('changeTurn substitutes J d for the turn', () => {
    const J = Float64Array.from({ length: 9 }, () => rng.gauss());
    const full = Array.from({ length: 36 }, () => rng.gauss());
    const H = Float64Array.from(full, (_, i) => (Math.floor(i / 6) >= i % 6 ? full[i]! : 0));
    const f = Float64Array.from({ length: 6 }, () => rng.gauss());
    const at = (r: number, c: number): number => H[6 * Math.max(r, c) + Math.min(r, c)]!;
    const T = (r: number, c: number): number => (r < 3 || c < 3 ? Number(r === c) : J[3 * (r - 3) + c - 3]!);
    const all = [0, 1, 2, 3, 4, 5];
    const expected = all.flatMap((r) => all.map((c) => (r < c ? 0 : all.reduce((s, i) => s + all.reduce((t, j) => t + T(i, r) * at(i, j) * T(j, c), 0), 0))));
    const g = all.map((r) => all.reduce((s, i) => s + T(i, r) * f[i]!, 0));
    changeTurn(H, f, J);
    expectClose(H, expected, 1e-12, 'H');
    expectClose(f, g, 1e-12, 'f');
  });
});

describe('contacts', () => {
  it('rows [n, t, b] have the Jacobians [e, r x e] and [-e, -r x e]', () => {
    for (let n = 0; n < 12; n++) {
      const scene = emptyScene();
      // A small box resting obliquely on the face of a large one.
      const rot = rotation();
      addBox(scene, [0, 0, 0], [1, 1, 1], 2, { rot });
      addBox(scene, Q.rotate(rot, [0.1, 1.299, 0.2]), [0.3, 0.3, 0.3], 1, { rot: Q.mul(rot, Q.fromAxisAngle([0, 1, 0], rng.range(-1, 1))) });
      const w = prepare(scene);
      expect(w.contacts.count).toBe(1);
      const m = w.contacts.manifolds[0]!;
      m.muS = m.muD = 10;
      expect(m.count).toBe(4);
      for (let k = 0; k < m.count; k++) {
        for (let row = 0; row < 3; row++) {
          for (const body of [0, 1]) {
            // With k = 0 and one unit multiplier the assembled force is minus the Jacobian (Eq. 9). Friction needs a normal force.
            const force = (lambda: Vec3): number[] => {
              m.c.fill(0, 0, 0);
              for (let c = 0; c < m.count; c++) {
                const o = c * CONTACT_STRIDE;
                m.c[o + KN] = m.c[o + KT] = 0;
                m.c[o + STICK] = 1;
                for (let r = 0; r < 3; r++) m.c[o + LAMBDA + r] = c === k ? lambda[r]! : 0;
              }
              return assembled(w, () => w.addManifold(m, body, true)).f;
            };
            const normal = force([1, 0, 0]);
            const J = row === 0 ? normal.map((x) => -x) : force([1, row === 1 ? 1 : 0, row === 2 ? 1 : 0]).map((x, i) => normal[i]! - x);
            const read = (): number => {
              w.refresh(body);
              w.evalContact(m, k * CONTACT_STRIDE, 0);
              return w.contactC[row]!;
            };
            expectClose(J, gradient(w, body, read), 1e-7, `contact ${k}, row ${row}, body ${body}`);
            w.refresh(body);
          }
        }
      }
    }
  });
});

describe('springs and tets', () => {
  const springWorld = (extra: Partial<SpringDesc> = {}): Solver => {
    const scene = emptyScene();
    for (let i = 0; i < 2; i++) addBody(scene, { pos: vec(2), rot: rotation(), inertia: [1, 2, 2.5] });
    addSpring(scene, 0, 1, 0.5, { anchorA: vec(), anchorB: vec(), ...extra });
    return prepare(scene);
  };

  it('a spring pulls along the exact gradient of its length', () => {
    for (let n = 0; n < 30; n++) {
      const w = springWorld();
      const s = w.springs[0]!;
      const C = w.evalSpring(s);
      for (const body of [0, 1]) {
        const { f } = assembled(w, () => w.addSpring(s, body, true));
        expectClose(f, gradient(w, body, () => w.evalSpring(s)).map((g) => -s.k * C * g), 1e-6 * s.k, `body ${body}`);
      }
    }
  });

  it('a tet pushes along the exact gradient of the stable Neo-Hookean energy, and its block is the exact Hessian', () => {
    const [mu, lambda] = [30, 80];
    for (let n = 0; n < 20; n++) {
      const scene = emptyScene();
      const rest: Vec3[] = [[0, 0, 0], [1, 0, 0.1], [0.2, 1, 0], [0, 0.1, 1]];
      for (const pos of rest) addBody(scene, { pos });
      addTet(scene, [0, 1, 2, 3], mu, lambda);
      const w = prepare(scene);
      const t = w.tets[0]!;
      t.k = lambda; // the ramp of Eq. 16 has arrived
      rest.forEach((_, i) => w.bodies.x.set(V.add(w.bodies.position(i), vec(0.25)), 3 * i));
      const energy = (): number => {
        const J = w.evalTet(t);
        const F = [0, 1, 2].flatMap((r) => [0, 1, 2].map((s) => [0, 1, 2, 3].reduce((sum, c) => sum + w.bodies.x[3 * c + r]! * t.g[3 * c + s]!, 0)));
        return t.volume * ((mu / 2) * (V.dot(F.slice(0, 3) as Vec3, F.slice(0, 3) as Vec3) + V.dot(F.slice(3, 6) as Vec3, F.slice(3, 6) as Vec3) +
          V.dot(F.slice(6) as Vec3, F.slice(6) as Vec3) - 3) + (lambda / 2) * (J - 1 - mu / lambda) ** 2);
      };
      for (let v = 0; v < 4; v++) {
        const { f, H } = assembled(w, () => w.addTet(t, v));
        expectClose(f.slice(0, 3), gradient(w, v, energy).slice(0, 3).map((g) => -g), 1e-5, 'force');
        const exact = hessian(w, v, 0, energy);
        for (let r = 0; r < 3; r++) for (let c = 0; c <= r; c++) expect(H[6 * r + c]).toBeCloseTo(exact[r]![c]!, 3);
      }
    }
  });
});

describe('bend elements', () => {
  it('push along the exact gradient of their energy, damping included, and their block is the exact Hessian', () => {
    const weights: BendDesc['weights'][] = [[-1, 2, -1, 0], [1, -1, -1, 1], [0.5, -2, 1.75, -0.25]];
    for (let n = 0; n < 30; n++) {
      const scene = emptyScene(), w3 = weights[n % 3]!, damping = n % 2 === 0 ? 0 : 0.03, stiffness = 40;
      for (let i = 0; i < 4; i++) addBody(scene, { pos: vec() });
      scene.bends = [{ bodies: w3[3] === 0 ? [0, 1, 2, 0] : [0, 1, 2, 3], weights: w3, stiffness, damping, springs: [0xffffffff, 0xffffffff] }];
      const w = prepare(scene), element = w.bends[0]!, h = 1 / 60;
      const sum = (x: ArrayLike<number>): number[] => [0, 1, 2].map((r) => element.bodies.reduce((s, b, c) => s + element.weights[c]! * x[3 * b + r]!, 0));
      const before = sum(w.bodies.xt);
      for (let i = 0; i < 4; i++) {
        w.bodies.x.set(V.add(w.bodies.position(i), vec(0.3)), 3 * i);
        w.refresh(i);
      }
      const energy = (): number => {
        const now = sum(w.bodies.x);
        return now.reduce((e, s, r) => e + (stiffness / 2) * s * s + ((stiffness * damping) / (2 * h)) * (s - before[r]!) ** 2, 0);
      };
      for (const v of new Set(element.bodies)) {
        const { f, H } = assembled(w, () => w.addBend(element, v));
        expectClose(f.slice(0, 3), gradient(w, v, energy).slice(0, 3).map((g) => -g), 1e-4, 'force');
        const exact = hessian(w, v, 0, energy);
        for (let r = 0; r < 3; r++) for (let c = 0; c <= r; c++) expect(H[6 * r + c]).toBeCloseTo(exact[r]![c]!, 2);
      }
    }
  });
});

// Sec. 3.5 replaces the second-derivative term G by the diagonal of its column norms.
describe('geometric stiffness', () => {
  it('ball joint: the diagonal holds the column norms of the second derivative of lambda . C', () => {
    for (let n = 0; n < 20; n++) {
      const w = jointWorld({ type: 'free' }, rotation());
      const j = w.joints[0]!;
      // Closed joint: B's anchor on A's.
      const { anchorA, anchorB } = w.scene.joints[0]!;
      const q = (i: number): Quat => Array.from(w.bodies.q.slice(4 * i, 4 * i + 4)) as Quat;
      w.bodies.x.set(V.sub(V.add(w.bodies.position(0), Q.rotate(q(0), anchorA)), Q.rotate(q(1), anchorB)), 3);
      const lambda = vec(10);
      j.k.fill(0);
      j.lambda.set(lambda);
      for (const body of [0, 1]) {
        const { diagonal } = assembled(w, () => w.addJoint(j, body, true));
        const G = hessian(w, body, 3, () => { const { C } = rowsOf(w); return V.dot(lambda, C.slice(0, 3) as Vec3); });
        expectClose(diagonal.slice(3), columnNorms(G), 1e-4, `body ${body}`);
      }
    }
  });

  it('spring: exact column norms for translation, for rotation at least the diagonal of the second derivative', () => {
    let least = Infinity;
    for (let n = 0; n < 200; n++) {
      const w = springWorldRod();
      const s = w.springs[0]!;
      s.k = 0;
      s.lambda = 10;
      for (const body of [0, 1]) {
        const { diagonal } = assembled(w, () => w.addSpring(s, body, true));
        const energy = (): number => s.lambda * w.evalSpring(s);
        expectClose(diagonal.slice(0, 3), columnNorms(hessian(w, body, 0, energy)), 1e-4, `body ${body}`);
        const G = hessian(w, body, 3, energy);
        columnNorms(G).forEach((norm, c) => {
          expect(diagonal[3 + c]).toBeGreaterThan(G[c]![c]! - 1e-4);
          if (norm > 1e-3) least = Math.min(least, diagonal[3 + c]! / norm);
        });
      }
    }
    // The part that comes from the direction of the spring turning is entered as g diag(r^2 - r r^T), which can fall short of the column
    // norm of Sec. 3.5, but not by much.
    expect(least).toBeGreaterThan(0.6);
    expect(least).toBeLessThan(1);
  });

  function springWorldRod(): Solver {
    const scene = emptyScene();
    for (let i = 0; i < 2; i++) addBody(scene, { pos: [4 * i, rng.gauss(), rng.gauss()], rot: rotation(), inertia: [1, 2, 2.5] });
    addSpring(scene, 0, 1, 0.5, { anchorA: vec(0.5), anchorB: vec(0.5), mode: 'rod', stiffness: Infinity });
    return prepare(scene);
  }

  it('cone: along the tilt k, across it the exact second derivative lambda / |t| of a limit on |t|', () => {
    for (let n = 0; n < 20; n++) {
      const swing = rng.range(0.6, 1.2);
      const w = jointWorld(CONE, swingTwist(swing, rng.range(-3, 3), 0));
      const j = w.joints[0]!;
      j.k.fill(50);
      j.k[3] = 0;
      j.c0.fill(0); // Eq. 18 would take most of the violation at x^t away
      const { C, J } = rowsOf(w);
      const t: Vec3 = [0, C[4]!, C[5]!];
      const { H } = assembled(w, () => w.addJoint(j, 1, true));
      const block = [0, 1, 2].map((r) => [0, 1, 2].map((c) => H[6 * (3 + Math.max(r, c)) + 3 + Math.min(r, c)]!));
      const arms = columnNorms(block); // non-zero only through the swing rows, for the linear rows carry no load
      expect(Math.max(...arms)).toBeGreaterThan(1);
      // E = k/2 (|t| - s)^2 has the Hessian k uu^T + k (1 - s / |t|) (1 - uu^T) in t.
      const size = V.length(t);
      const axis = (r: number): Vec3 => J[1].slice(6 * r + 3, 6 * r + 6) as Vec3;
      const project = (y: number, z: number): Vec3 => V.addScaled(V.scale(axis(4), y), axis(5), z);
      const [along, across] = [project(t[1] / size, t[2] / size), project(-t[2] / size, t[1] / size)];
      const linear = assembledLinear(w, j);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
        const expected = 50 * along[r]! * along[c]! + 50 * (1 - 0.5 / size) * across[r]! * across[c]!;
        expect(block[r]![c]! - linear[r]![c]!).toBeCloseTo(expected, 6);
      }
    }
  });

  /** The rotational block of the same joint without its angular rows. */
  function assembledLinear(w: Solver, j: { k: Float64Array }): number[][] {
    const k = [...j.k];
    j.k.fill(0, 3);
    const { H } = assembled(w, () => w.addJoint(j, 1, true));
    j.k.set(k);
    return [0, 1, 2].map((r) => [0, 1, 2].map((c) => H[6 * (3 + Math.max(r, c)) + 3 + Math.min(r, c)]!));
  }
});
