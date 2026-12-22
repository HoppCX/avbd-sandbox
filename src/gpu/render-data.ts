// Packs what only the renderer reads: visual instances, materials and surface meshes (docs/ARCHITECTURE.md, "Render data").
import { srgbToLinear } from '../render/color.ts';
import type { MaterialDesc, SceneDesc, SurfaceDesc, VisualDesc, VisualShape } from '../scene/types.ts';
import type { RenderSurface } from '../sim/types.ts';
import { Words } from './layout.ts';
import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';

export const VISUAL_WORDS = 16;
export const MATERIAL_WORDS = 8;

const SHAPE_CODE: Record<VisualShape['type'], number> = { box: 0, sphere: 1, capsule: 2, plane: 3, cylinder: 4, torus: 5 };

function dims(s: VisualShape): number[] {
  switch (s.type) {
    case 'box': return s.half;
    case 'sphere': return [s.radius];
    case 'capsule': case 'cylinder': return [s.radius, s.halfLength];
    case 'torus': return [s.radius, s.tube];
    case 'plane': return [];
  }
}

export function packVisual(w: Words, at: number, v: VisualDesc): void {
  w.f.set(v.pos, at);
  w.f.set(v.rot, at + 4);
  w.f.set(dims(v.shape), at + 8);
  w.u.set([v.body, SHAPE_CODE[v.shape.type], v.material, 0], at + 12);
}

export function packMaterial(w: Words, at: number, m: MaterialDesc): void {
  w.f.set([...m.color.map(srgbToLinear), m.roughness ?? 0.6, m.metalness ?? 0, m.emissive ?? 0], at);
  w.u[at + 6] = m.pattern ?? 0;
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
    material: s.material, doubleSided: s.doubleSided,
  };
}

/** Height of the first level plane, which the renderer draws as the ground. */
export function groundHeight(scene: SceneDesc): number | null {
  for (const c of scene.colliders) {
    if (c.shape.type !== 'plane') continue;
    const body = scene.bodies[c.body]!;
    const up = quat.rotate(quat.mul(body.rot, c.rot), [0, 1, 0]);
    if (up[1] > 0.9999) return v3.add(body.pos, quat.rotate(body.rot, c.pos))[1];
  }
  return null;
}
