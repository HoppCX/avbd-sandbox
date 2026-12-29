// Where things lie in the record of a hull (packHull in src/math/hull.ts). The importer declares `hulls: array<vec4f>`, RenderWorld.hulls.

struct HullRecord { vertices: u32, faces: u32, triangles: u32, vertexCount: u32, faceCount: u32, triangleCount: u32 }

/// `code` is dims.x of an instance: 4 * place + class.
fn hullRecord(code: f32) -> HullRecord {
  let at = u32(code) >> 2u;
  let n = vec4u(hulls[at]);
  let faces = at + 1u + n.x;
  return HullRecord(at + 1u, faces, faces + 2u * n.y + n.z, n.x, n.y, n.w);
}
