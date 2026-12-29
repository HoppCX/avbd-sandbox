// Packs what only the renderer reads: visual instances, materials and surface meshes (docs/ARCHITECTURE.md, "Render data").
import { hullOf, hullRadius, hullTriangles } from '../math/hull.ts';
import { srgbToLinear } from '../render/color.ts';
import type { MaterialDesc, SurfaceDesc, VisualDesc, VisualShape } from '../scene/types.ts';
import type { RenderSurface } from '../sim/types.ts';
import { Words } from './layout.ts';

export const VISUAL_WORDS = 16;
export const MATERIAL_WORDS = 8;

/** Of fabric that says nothing else. */
export const DEFAULT_SHEER = 0.42;

const SHAPE_CODE: Record<VisualShape['type'], number> = { box: 0, sphere: 1, capsule: 2, plane: 3, cylinder: 4, torus: 5, hull: 7 };

/** Triangles that the renderer draws of a hull, by class: a cobble should not cost as much as a gem (`hull` buckets of src/render/geometry.ts). */
export const HULL_CLASSES = [12, 28, 60] as const;

/** `hull` is where the record of its hull begins in RenderWorld.hulls, in vec4f. A float holds four times that exactly for any table that fits. */
export function visualDims(s: VisualShape, hull = 0): number[] {
  switch (s.type) {
    case 'box': return s.half;
    case 'sphere': return [s.radius];
    case 'capsule': case 'cylinder': return [s.radius, s.halfLength];
    case 'torus': return [s.radius, s.tube];
    case 'hull': return [4 * hull + HULL_CLASSES.findIndex((most) => hullTriangles(hullOf(s.points)) <= most), hullRadius(s.points), 1];
    case 'plane': return [];
  }
}

/** `hull`: see visualDims. */
export function packVisual(w: Words, at: number, v: VisualDesc, hull = 0): void {
  w.f.set(v.pos, at);
  w.f.set(v.rot, at + 4);
  w.f.set(visualDims(v.shape, hull), at + 8);
  w.u.set([v.body, SHAPE_CODE[v.shape.type], v.material, 0], at + 12);
}

export function packMaterial(w: Words, at: number, m: MaterialDesc): void {
  w.f.set([...m.color.map(srgbToLinear), m.roughness ?? 0.6, m.metalness ?? 0, m.emissive ?? 0], at);
  w.u[at + 6] = m.pattern ?? 0;
  w.f[at + 7] = m.sheer ?? DEFAULT_SHEER;
}

export function uploadSurface(device: GPUDevice, s: SurfaceDesc): RenderSurface {
  const upload = (label: string, data: Uint32Array | Float32Array): GPUBuffer => {
    const buffer = device.createBuffer({ label, size: Math.max(16, data.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, data as Float32Array<ArrayBuffer>);
    return buffer;
  };
  return {
    triangles: upload('surface.triangles', s.triangles), triangleCount: s.triangles.length / 3,
    tearSprings: s.tearSprings ? upload('surface.tears', s.tearSprings) : null, uvs: s.uvs ? upload('surface.uvs', s.uvs) : null,
    size: s.size, material: s.material, doubleSided: s.doubleSided,
  };
}
