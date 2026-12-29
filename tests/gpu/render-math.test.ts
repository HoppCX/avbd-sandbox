import { describe, expect, test } from 'vitest';
import { RAMPS, SOLVER_PALETTE, hexToLinear, toneMap, toneMapInverse } from '../../src/render/color.ts';
import { LOD_COUNT, FIRST_BUCKET, MeshShape, buildMeshLibrary, meshPoint } from '../../src/render/geometry.ts';
import { cameraFrame, dot, fitCascades, internalSize, lightBasis, transformPoint } from '../../src/render/math.ts';
import { THEMES } from '../../src/render/theme.ts';
import { bvhLevels } from '../../src/render/overlay.ts';
import type { Vec3 } from '../../src/scene/types.ts';

const camera = { eye: [3, 4, 9] as Vec3, target: [0, 1, 0] as Vec3, up: [0, 1, 0] as Vec3, fov: 0.8 };

describe('meshes', () => {
  const lib = buildMeshLibrary();
  // Volumes from the divergence theorem: positive only if every triangle winds outwards.
  const cases = [
    ['sphere', [1, 0], (4 / 3) * Math.PI],
    ['capsule', [1, 0.5], (4 / 3) * Math.PI + Math.PI],
    ['cylinder', [1, 0.5], Math.PI],
    ['torus', [1, 0.25], 2 * Math.PI ** 2 * 0.25 ** 2],
  ] as const;
  test.each(cases)('%s is closed, faces outwards and converges to the true volume', (name, dims, exact) => {
    let previous = 0;
    for (let lod = 0; lod < LOD_COUNT[name]; lod++) {
      const b = lib.buckets[FIRST_BUCKET[name] + lod]!;
      expect(b.shape).toBe(MeshShape[name]);
      const edges = new Map<string, number>();
      const key = (p: readonly number[]): string => p.map((x) => (Math.round(x * 1e4) + 0).toString()).join();
      let volume = 0;
      for (let i = 0; i < b.indexCount; i += 3) {
        const [p, q, r] = [0, 1, 2].map((k) => meshPoint(b.shape, lib.vertices, (b.baseVertex + lib.indices[b.firstIndex + i + k]!) * 4, dims)) as [Vec3, Vec3, Vec3];
        volume += (p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0])) / 6;
        const k = [p, q, r].map(key);
        for (let e = 0; e < 3; e++) {
          const a = k[e]!, c = k[(e + 1) % 3]!;
          if (a === c) continue; // poles collapse one side of their quads
          edges.set(`${a}>${c}`, (edges.get(`${a}>${c}`) ?? 0) + 1);
        }
      }
      for (const [e, n] of edges) { const [a, c] = e.split('>'); expect(edges.get(`${c}>${a}`), e).toBe(n); }
      expect(volume).toBeGreaterThan(previous);
      expect(volume).toBeLessThan(exact * 1.0001);
      previous = volume;
    }
    expect(previous).toBeGreaterThan(exact * 0.985);
  });
  test('boxes come first and need no vertices', () => { expect(lib.buckets[0]).toMatchObject({ shape: 0, indexCount: 18, firstIndex: 0, baseVertex: 0 }); });
});

describe('camera and cascades', () => {
  const cam = cameraFrame(camera, 1.6);
  const at = (nx: number, ny: number, depth: number): Vec3 =>
    [0, 1, 2].map((i) => cam.eye[i]! + (cam.forward[i]! + nx * cam.tanX * cam.right[i]! + ny * cam.tanY * cam.up[i]!) * depth) as Vec3;

  test('projection and reconstruction are inverses, depth is reversed', () => {
    for (const [nx, ny, d] of [[0, 0, 2], [0.7, -0.4, 50], [-1, 1, 3000]] as const) {
      const c = transformPoint(cam.viewProj, at(nx, ny, d));
      expect(c[0] / c[3]).toBeCloseTo(nx, 3);
      expect(c[1] / c[3]).toBeCloseTo(ny, 3);
      expect(cam.near / (c[2] / c[3])).toBeCloseTo(d, 0);
    }
  });
  test('frustum planes point inwards', () => {
    const side = (p: Vec3): number => Math.min(...[0, 1, 2, 3, 4].map((i) => dot(Array.from(cam.planes.slice(i * 4, i * 4 + 3)) as Vec3, p) + cam.planes[i * 4 + 3]!));
    expect(side(at(0.99, 0.99, 5))).toBeGreaterThan(0);
    for (const p of [at(1.05, 0, 5), at(-1.05, 0, 5), at(0, 1.05, 5), at(0, -1.05, 5), at(0, 0, -1)]) expect(side(p)).toBeLessThan(0);
  });
  test('each cascade contains its slice of the frustum', () => {
    let near = cam.near;
    for (const c of fitCascades(cam, THEMES.day.lighting.sun, 2048)) {
      for (const d of [near, c.far]) for (const nx of [-1, 1]) for (const ny of [-1, 1]) {
        const q = transformPoint(c.matrix, at(nx, ny, d));
        expect(Math.max(Math.abs(q[0]), Math.abs(q[1]))).toBeLessThan(1.001);
        expect(q[2]).toBeGreaterThan(0);
        expect(q[2]).toBeLessThan(1);
      }
      near = c.far;
    }
  });
  test('cascades keep their size and move in whole texels as the camera moves', () => {
    const sun = THEMES.night.lighting.sun;
    const a = fitCascades(cam, sun, 2048);
    const b = fitCascades(cameraFrame({ ...camera, eye: [3.013, 4.007, 9.011], target: [0.013, 1.007, 0.011] }, 1.6), sun, 2048);
    a.forEach((c, i) => {
      expect(b[i]!.texel).toBe(c.texel);
      for (const k of [12, 13]) {
        const shift = ((c.matrix[k]! - b[i]!.matrix[k]!) * c.extent) / c.texel;
        expect(Math.abs(shift - Math.round(shift))).toBeLessThan(0.02);
      }
    });
  });
  test('light space is right handed with depth growing away from the sun', () => {
    const sun = THEMES.day.lighting.sun, { x, y, z } = lightBasis(sun);
    expect(dot(z, sun)).toBeCloseTo(-1);
    for (const [p, q] of [[x, y], [y, z], [z, x]] as const) expect(dot(p, q)).toBeCloseTo(0);
  });
});

test('the tone curve inverts exactly for both themes', () => {
  for (const t of Object.values(THEMES)) for (const h of [t.background, t.backgroundTop]) {
    const c = hexToLinear(h);
    toneMap(toneMapInverse(c)).forEach((v, i) => expect(v).toBeCloseTo(c[i]!, 6));
  }
});

test('ramps are monotone in lightness and classes are distinct', () => {
  const lightness = (h: string): number => { const [r, g, b] = hexToLinear(h); return Math.cbrt(0.2126 * r + 0.7152 * g + 0.0722 * b); };
  for (const ramp of Object.values(RAMPS)) {
    const l = ramp.stops.map(lightness), sign = Math.sign(l[1]! - l[0]!);
    for (let i = 1; i < l.length; i++) expect((l[i]! - l[i - 1]!) * sign).toBeGreaterThan(0.01);
    for (const t of ramp.ticks) { expect(t.at).toBeGreaterThanOrEqual(0); expect(t.at).toBeLessThanOrEqual(1); }
  }
  expect(new Set(SOLVER_PALETTE).size).toBe(16);
});

test('BVH overlay skips levels too fine to read', () => {
  expect(bvhLevels(16)).toEqual({ first: 0, count: 21 });
  expect(bvhLevels(65536)).toEqual({ first: 65536 + 16384, count: 4096 + 1024 + 256 + 64 + 16 + 4 + 1 });
});

describe('internal resolution', () => {
  const size = (w: number, h: number, scale: number, most = 16e6): [number, number] => internalSize([w, h], scale, most, 8192);
  test('is that of the canvas up to a comfortable number of pixels', () => {
    expect(size(1920, 1080, 1)).toEqual([1920, 1080]);
    expect(size(3024, 1964, 1)).toEqual([3024, 1964]);
    expect(size(1920, 1080, 0.5)).toEqual([960, 540]);
    expect(size(1920, 1080, 1.5)).toEqual([2880, 1620]);
    const [w, h] = size(3840, 2160, 1);
    expect(w * h / 6e6).toBeCloseTo(1, 2);
    expect(w / h).toBeCloseTo(16 / 9, 2);
  });
  test('grows without a jump when more is asked for, but never beyond the memory or the longest texture', () => {
    let before = 0;
    for (let scale = 0.25; scale <= 2; scale += 0.05) {
      const [w, h] = size(3840, 2160, scale), pixels = w * h;
      expect(pixels).toBeGreaterThanOrEqual(before);
      expect(pixels).toBeLessThanOrEqual(16.1e6);
      if (before > 0) expect(pixels / before).toBeLessThan(1.5);
      before = pixels;
    }
    const [w, h] = size(3840, 2160, 1, 1e6);
    expect(w * h / 1e6).toBeCloseTo(1, 2);
    expect(size(8192, 400, 2)).toEqual([8192, 400]);
  });
});
