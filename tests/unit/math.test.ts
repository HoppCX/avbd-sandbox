import { describe, expect, it } from 'vitest';
import * as M from '../../src/math/mat3.ts';
import * as Q from '../../src/math/quat.ts';
import { createRng } from '../../src/math/rng.ts';
import * as V from '../../src/math/vec.ts';
import type { Quat, Vec3 } from '../../src/scene/types.ts';

const rng = createRng(7);
const randomVec = (s = 1): Vec3 => [s * rng.gauss(), s * rng.gauss(), s * rng.gauss()];
const randomQuat = (): Quat => Q.normalize([rng.gauss(), rng.gauss(), rng.gauss(), rng.gauss()]);
const close = (a: readonly number[], b: readonly number[], tolerance = 1e-10): void => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThan(tolerance));
};

describe('vectors', () => {
  it('has a right-handed cross product', () => {
    expect(V.cross([1, 0, 0], [0, 1, 0])).toEqual([0, 0, 1]);
    for (let i = 0; i < 50; i++) {
      const [a, b] = [randomVec(), randomVec()];
      const c = V.cross(a, b);
      expect(Math.abs(V.dot(a, c))).toBeLessThan(1e-12);
      expect(V.lengthSq(c) + V.dot(a, b) ** 2).toBeCloseTo(V.lengthSq(a) * V.lengthSq(b), 9);
    }
  });
  it('normalises, with a fallback for zero', () => {
    expect(V.length(V.normalize([3, -4, 12]))).toBeCloseTo(1, 14);
    expect(V.normalize([0, 0, 0], [1, 0, 0])).toEqual([1, 0, 0]);
  });
  it('finds unit perpendiculars for every axis', () => {
    for (const n of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1], [-1, 0, 0], V.normalize([1, 1, 1])] as Vec3[]) {
      const p = V.anyPerpendicular(n);
      expect(V.dot(p, n)).toBeCloseTo(0, 14);
      expect(V.length(p)).toBeCloseTo(1, 14);
    }
  });
});

describe('quaternions', () => {
  it('rotates by the right-hand rule', () => {
    close(Q.rotate(Q.fromAxisAngle([0, 0, 1], Math.PI / 2), [1, 0, 0]), [0, 1, 0]);
    close(Q.rotate(Q.fromAxisAngle([0, 1, 0], Math.PI / 2), [1, 0, 0]), [0, 0, -1]);
  });
  it('composes right to left and agrees with matrices', () => {
    for (let i = 0; i < 50; i++) {
      const [a, b] = [randomQuat(), randomQuat()];
      const v = randomVec();
      close(Q.rotate(Q.mul(a, b), v), Q.rotate(a, Q.rotate(b, v)));
      close(M.mulVec(M.fromQuat(a), v), Q.rotate(a, v));
      close(Q.rotateInv(a, Q.rotate(a, v)), v);
      close(Q.mul(a, Q.conj(a)), [0, 0, 0, 1]);
    }
  });
  it('converts rotation vectors both ways, up to a half turn', () => {
    for (const angle of [0, 1e-9, 1e-4, 1, 3.1]) {
      const r = V.scale(V.normalize([1, -2, 0.5]), angle);
      close(Q.toRotationVector(Q.fromRotationVector(r)), r, 1e-9);
    }
    // q and -q are the same rotation; the short way round is wanted.
    const q = Q.fromAxisAngle([1, 0, 0], 0.4);
    close(Q.toRotationVector([-q[0], -q[1], -q[2], -q[3]]), [0.4, 0, 0]);
  });
  it('turns one direction into another, opposite ones included', () => {
    for (let i = 0; i < 50; i++) {
      const [a, b] = [V.normalize(randomVec()), V.normalize(randomVec())];
      close(Q.rotate(Q.fromTo(a, b), a), b);
      close(Q.rotate(Q.fromTo(a, V.neg(a)), a), V.neg(a));
    }
  });
  it('recovers a rotation from its basis', () => {
    for (let i = 0; i < 50; i++) {
      const q = randomQuat();
      const p = Q.fromBasis(Q.rotate(q, [1, 0, 0]), Q.rotate(q, [0, 1, 0]), Q.rotate(q, [0, 0, 1]));
      expect(Math.abs(p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3])).toBeCloseTo(1, 10);
    }
  });
  it('interpolates at constant speed', () => {
    const b = Q.fromAxisAngle([0, 1, 0], 1.2);
    close(Q.toRotationVector(Q.slerp([0, 0, 0, 1], b, 0.25)), [0, 0.3, 0]);
    close(Q.toRotationVector(Q.slerp([0, 0, 0, 1], [-b[0], -b[1], -b[2], -b[3]], 0.25)), [0, 0.3, 0]);
  });
});

describe('matrices', () => {
  it('inverts and refuses singular input', () => {
    for (let i = 0; i < 50; i++) {
      const m = M.fromColumns(randomVec(), randomVec(), randomVec());
      close(M.mul(m, M.inverse(m)), M.identity(), 1e-7);
      expect(M.determinant(M.transpose(m))).toBeCloseTo(M.determinant(m), 9);
    }
    expect(() => M.inverse([1, 2, 3, 2, 4, 6, 0, 0, 1])).toThrow();
  });
  it('diagonalises symmetric matrices with a proper rotation', () => {
    for (let i = 0; i < 100; i++) {
      const R = M.fromQuat(randomQuat());
      // Every third case has a repeated eigenvalue.
      const d: Vec3 = i % 3 ? randomVec(5) : [2, 2, rng.range(-1, 4)];
      const A = M.mul(M.mul(R, M.diagonal(d)), M.transpose(R));
      const e = M.eigenSymmetric(A);
      const P = M.fromQuat(e.rotation);
      close(M.mul(M.mul(P, M.diagonal(e.values)), M.transpose(P)), A, 1e-8);
      expect(M.determinant(P)).toBeCloseTo(1, 10);
      close([...e.values].sort((a, b) => a - b), [...d].sort((a, b) => a - b), 1e-8);
    }
  });
});

describe('random numbers', () => {
  it('repeats for a seed, differs between seeds, and has the right moments', () => {
    const [a, b, c] = [createRng(1), createRng(1), createRng(2)];
    const xs = Array.from({ length: 20_000 }, () => a.next());
    expect(xs.slice(0, 20)).toEqual(Array.from({ length: 20 }, () => b.next()));
    expect(xs[0]).not.toBe(c.next());
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(xs.reduce((s, x) => s + x, 0) / xs.length).toBeCloseTo(0.5, 1);
    const g = Array.from({ length: 20_000 }, () => c.gauss());
    expect(Math.abs(g.reduce((s, x) => s + x, 0) / g.length)).toBeLessThan(0.03);
    expect(g.reduce((s, x) => s + x * x, 0) / g.length).toBeCloseTo(1, 1);
  });
});
