// Convex hulls among the instances. Every draw has as many vertices as the largest hull of its class needs (geometry.ts), and the vertex shader pulls
// the triangles from the record (packHull in src/math/hull.ts). Records are never scaled, so that all bodies of one shape share theirs.
#import "render/instance"
@group(0) @binding(4) var<storage, read> hulls: array<vec4f>;
#import "render/hull_record"

struct HullPoint { p: vec3f, triangle: u32 }

/// Vertices beyond the last triangle all fall on the centre of the body, and the triangles between them have no area.
fn hullLocal(vid: u32, inst: Inst) -> HullPoint {
  let h = hullRecord(inst.dims.x);
  if (vid >= 3u * h.triangleCount) { return HullPoint(vec3f(0.0), 0u); }
  let triangle = h.triangles + vid / 3u;
  return HullPoint(hulls[h.vertices + u32(hulls[triangle][vid % 3u])].xyz * inst.dims.z, triangle);
}

@vertex fn hullDepth(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> @builtin(position) @invariant vec4f {
  let inst = insts[instanceOf(iid)];
  return project(inst, hullLocal(vid, inst).p);
}
