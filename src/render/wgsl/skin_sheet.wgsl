// What skin.wgsl and skin_torn.wgsl share. The importer provides `springs: array<Spring>` and `normals: array<atomic<i32>>`.
#import "render/piece"

struct SurfaceInfo { triangleCount: u32, hasTears: u32, size: vec2f }   // size: metres of the whole sheet along u and v, or 0

/// The triangles with a broken edge. The first three are arguments of indirect dispatches, which do nothing while there is no such triangle.
struct Torn {
  triangles: Groups,       // enough for all triangles of the sheet
  count: atomic<u32>,
  vertices: Groups,        // for all bodies
  _p0: u32,
  pieces: Groups,          // for the triangles in `list`
  _p1: u32,
  list: array<u32>,        // triangle, and which of its edges are broken from BROKEN_SHIFT on
}
struct Groups { x: atomic<u32>, y: u32, z: u32 }

const FIXED: f32 = 1048576.0;

fn isBroken(spring: u32) -> bool { return spring != NONE && (springs[spring].flags & SF_BROKEN) != 0u; }

fn addNormal(body: u32, n: vec3f) {
  let v = vec3i(round(n * FIXED));
  atomicAdd(&normals[body * 4u], v.x);
  atomicAdd(&normals[body * 4u + 1u], v.y);
  atomicAdd(&normals[body * 4u + 2u], v.z);
}

fn cornerAngle(a: vec3f, b: vec3f) -> f32 {
  return acos(clamp(dot(a, b) / max(length(a) * length(b), 1e-20), -1.0, 1.0));
}

fn addTriangle(v: vec3u, a: vec3f, b: vec3f, c: vec3f) {
  let n = cross(b - a, c - a);
  let len = length(n);
  if (len < 1e-14) { return; }
  let u = n / len;
  addNormal(v.x, u * cornerAngle(b - a, c - a));
  addNormal(v.y, u * cornerAngle(c - b, a - b));
  addNormal(v.z, u * cornerAngle(a - c, b - c));
}
