// Generated meshes for the instanced shapes. One vec4f per vertex holds *parameters*, not a position: the vertex shader turns
// them into a point using the instance's own dimensions, so one mesh serves every radius and length without distorting it.
//
//   sphere    xyz = unit direction
//   capsule   xyz = unit direction, w = +-1 selects the end the vertex moves with
//   cylinder  x, z = direction times 0 or 1, y = +-1 end, w = 1 on the flat caps
//   torus     x = cos u, y = sin u (around the ring), z = cos v, w = sin v (around the tube)
//   coil      x = position along the wire 0..1, y = cos v, z = sin v, w = wire radius scale (0 closes the ends)
//
// Boxes need no vertex data: the vertex shader emits the three faces that look at the viewer (six triangles instead of twelve).
// Hulls need none either, but have pipelines of their own, which pull the triangles from their records (wgsl/instance_hull.wgsl).

import { HULL_CLASSES } from '../gpu/render-data.ts';

export const MeshShape = { box: 0, sphere: 1, capsule: 2, cylinder: 4, torus: 5, coil: 6, hull: 7 } as const;

export interface MeshRange { shape: number; indexCount: number; firstIndex: number; baseVertex: number }

export interface MeshLibrary {
  vertices: Float32Array<ArrayBuffer>;
  indices: Uint16Array<ArrayBuffer>;
  /** One entry per draw bucket. Buckets of the same shape are consecutive, coarse to fine. */
  buckets: MeshRange[];
}

/** Level-of-detail counts per shape. cull.wgsl receives the first bucket of each shape through these. */
export const LOD_COUNT = { box: 1, sphere: 5, capsule: 4, cylinder: 3, torus: 3, coil: 2, hull: 3 } as const;
export const FIRST_BUCKET = { box: 0, sphere: 1, capsule: 6, cylinder: 10, torus: 13, coil: 16, hull: 18 } as const;
export const BUCKETS = 21;

export interface Mesh { vertices: number[]; indices: number[] }

export function icosphere(subdivisions: number): Mesh {
  const t = (1 + Math.sqrt(5)) / 2;
  const points: [number, number, number][] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  let faces: [number, number, number][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  for (let s = 0; s < subdivisions; s++) {
    const cache = new Map<number, number>();
    const mid = (a: number, b: number): number => {
      const key = Math.min(a, b) * 65536 + Math.max(a, b);
      let at = cache.get(key);
      if (at === undefined) {
        const p = points[a]!, q = points[b]!;
        at = points.push([p[0] + q[0], p[1] + q[1], p[2] + q[2]].map((x) => x / 2) as [number, number, number]) - 1;
        cache.set(key, at);
        const len = Math.hypot(...points[at]!), r = Math.hypot(...p);
        points[at] = points[at]!.map((x) => (x * r) / len) as [number, number, number];
      }
      return at;
    };
    faces = faces.flatMap(([a, b, c]) => {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]] as [number, number, number][];
    });
  }
  return {
    vertices: points.flatMap((p) => { const l = Math.hypot(...p); return [p[0] / l, p[1] / l, p[2] / l, 0]; }),
    indices: faces.flat(),
  };
}

/** Joins consecutive rings of `n + 1` vertices with quads wound to face outwards. */
function stitch(indices: number[], rings: number, n: number, flip: boolean): void {
  for (let r = 0; r + 1 < rings; r++) {
    for (let i = 0; i < n; i++) {
      const a = r * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
      if (flip) indices.push(a, b, c, b, d, c);
      else indices.push(a, c, b, b, c, d);
    }
  }
}

export function capsule(segments: number): Mesh {
  const vertices: number[] = [], indices: number[] = [];
  const rows = Math.max(2, segments / 4);
  for (const end of [1, -1]) {
    for (let r = 0; r <= rows; r++) {
      const phi = end > 0 ? ((1 - r / rows) * Math.PI) / 2 : ((-r / rows) * Math.PI) / 2;
      for (let i = 0; i <= segments; i++) {
        const a = (i / segments) * 2 * Math.PI;
        vertices.push(Math.cos(phi) * Math.cos(a), Math.sin(phi), Math.cos(phi) * Math.sin(a), end);
      }
    }
  }
  stitch(indices, 2 * (rows + 1), segments, true);
  return { vertices, indices };
}

export function cylinder(segments: number): Mesh {
  const vertices: number[] = [], indices: number[] = [];
  for (const y of [1, -1]) {
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * 2 * Math.PI;
      vertices.push(Math.cos(a), y, Math.sin(a), 0);
    }
  }
  stitch(indices, 2, segments, true);
  for (const y of [1, -1]) {
    const centre = vertices.length / 4;
    vertices.push(0, y, 0, 1);
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * 2 * Math.PI;
      vertices.push(Math.cos(a), y, Math.sin(a), 1);
    }
    for (let i = 1; i <= segments; i++) {
      if (y > 0) indices.push(centre, centre + i + 1, centre + i);
      else indices.push(centre, centre + i, centre + i + 1);
    }
  }
  return { vertices, indices };
}

export function torus(around: number, tube: number): Mesh {
  const vertices: number[] = [], indices: number[] = [];
  for (let r = 0; r <= around; r++) {
    const u = (r / around) * 2 * Math.PI;
    for (let i = 0; i <= tube; i++) {
      const v = (i / tube) * 2 * Math.PI;
      vertices.push(Math.cos(u), Math.sin(u), Math.cos(v), Math.sin(v));
    }
  }
  stitch(indices, around + 1, tube, true);
  return { vertices, indices };
}

export const COIL_TURNS = 14;

export function coil(perTurn: number, sides: number): Mesh {
  const vertices: number[] = [], indices: number[] = [];
  const steps = COIL_TURNS * perTurn;
  for (let r = -1; r <= steps + 1; r++) {
    const t = Math.min(1, Math.max(0, r / steps));
    const closed = r < 0 || r > steps ? 0 : 1;
    for (let i = 0; i <= sides; i++) {
      const v = (i / sides) * 2 * Math.PI;
      vertices.push(t, Math.cos(v), Math.sin(v), closed);
    }
  }
  stitch(indices, steps + 3, sides, true);
  return { vertices, indices };
}

/** The point the vertex shader produces for a parameter vertex (coils excepted). Used by tests to check winding and closure. */
export function meshPoint(shape: number, v: ArrayLike<number>, at: number, dims: readonly [number, number]): [number, number, number] {
  const x = v[at]!, y = v[at + 1]!, z = v[at + 2]!, w = v[at + 3]!;
  switch (shape) {
    case MeshShape.sphere: return [x * dims[0], y * dims[0], z * dims[0]];
    case MeshShape.capsule: return [x * dims[0], y * dims[0] + w * dims[1], z * dims[0]];
    case MeshShape.cylinder: return [x * dims[0], y * dims[1], z * dims[0]];
    case MeshShape.torus: { const r = dims[0] + dims[1] * z; return [x * r, dims[1] * w, y * r]; }
    default: throw new Error(`No parametric point for shape ${shape}`);
  }
}

export function buildMeshLibrary(): MeshLibrary {
  const vertices: number[] = [], indices: number[] = [], buckets: MeshRange[] = [];
  const put = (shape: number, mesh: Mesh): void => {
    buckets.push({ shape, indexCount: mesh.indices.length, firstIndex: indices.length, baseVertex: vertices.length / 4 });
    vertices.push(...mesh.vertices);
    indices.push(...mesh.indices);
  };
  // Three quads; vertex_index = face * 4 + corner.
  put(MeshShape.box, { vertices: [], indices: [0, 1, 2, 2, 1, 3, 4, 5, 6, 6, 5, 7, 8, 9, 10, 10, 9, 11] });
  for (let s = 1; s <= LOD_COUNT.sphere; s++) put(MeshShape.sphere, icosphere(s));
  for (const n of [8, 20, 48, 96]) put(MeshShape.capsule, capsule(n));
  for (const n of [12, 28, 80]) put(MeshShape.cylinder, cylinder(n));
  for (const [a, b] of [[14, 7], [32, 12], [80, 28]] as const) put(MeshShape.torus, torus(a, b));
  for (const [a, b] of [[10, 4], [24, 8]] as const) put(MeshShape.coil, coil(a, b));
  // Not indexed, and of the same detail at any size: enough vertices for the largest hull of each class.
  for (const triangles of HULL_CLASSES) buckets.push({ shape: MeshShape.hull, indexCount: 3 * triangles, firstIndex: 0, baseVertex: 0 });
  if (buckets.length !== BUCKETS) throw new Error('Mesh buckets out of step with FIRST_BUCKET');
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices), buckets };
}
