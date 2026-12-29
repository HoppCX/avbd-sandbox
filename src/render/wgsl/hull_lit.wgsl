// Hulls in the lit pass: flat faces, whose edges catch the light like those of boxes.
#import "render/instance_lit"
#import "render/instance_hull"

struct HullVaryings {
  @builtin(position) @invariant clip: vec4f,
  @location(0) local: vec3f,
  @location(1) sides: vec3f,                             // metres from the sides ab, bc, ca of the triangle
  @location(2) @interpolate(flat) index: u32,
  @location(3) @interpolate(flat) triangle: u32,         // of the hull, in vec4f from the start of the records
}

@vertex fn hullLit(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> HullVaryings {
  let index = instanceOf(iid);
  let inst = insts[index];
  let at = hullLocal(vid, inst);
  if (at.triangle == 0u) { return HullVaryings(project(inst, at.p), at.p, vec3f(0.0), index, 0u); }
  let first = hullRecord(inst.dims.x).vertices;
  let t = vec3u(hulls[at.triangle].xyz);
  // Across from a corner lies the side between the other two, which begins with the next.
  let k = vid % 3u;
  let b = hulls[first + t[(k + 1u) % 3u]].xyz * inst.dims.z;
  let along = normalize(hulls[first + t[(k + 2u) % 3u]].xyz * inst.dims.z - b);
  var sides = vec3f(0.0);
  sides[(k + 1u) % 3u] = length(cross(at.p - b, along));
  return HullVaryings(project(inst, at.p), at.p, sides, index, at.triangle);
}

fn hullPlane(h: HullRecord, face: u32) -> vec4f { return hulls[h.faces + 2u * face]; }

@fragment fn litHull(v: HullVaryings) -> @location(0) vec4f {
  let inst = insts[v.index];
  let px = max(length(dpdx(v.local)), length(dpdy(v.local)));
  let depthSlope = fwidth(viewDepth(v.clip.z));
  let h = hullRecord(inst.dims.x);
  // Three times six bits behind the face: what lies across the sides.
  let w = hulls[v.triangle].w;
  let face = hullPlane(h, u32(w)).xyz;
  let beyond = (vec3u(u32(fract(w) * 262144.0)) >> vec3u(12u, 6u, 0u)) & vec3u(63u);
  // As in bevel(): at the edge the normal points half way between the two faces, and what is thinner than a pixel fades.
  let radius = clamp(0.045 * inst.dims.y, 0.0008, 0.06);
  let shown = saturate(radius / max(px, 1e-6) * 0.7);
  var n = face;
  var edge = 0.0;
  for (var i = 0u; i < 3u; i++) {
    if (beyond[i] >= h.faceCount) { continue; }
    let q = saturate(1.0 - v.sides[i] / radius) * shown;
    let other = hullPlane(h, beyond[i]).xyz;
    n += q * other;
    // Blunt edges wear less than sharp ones.
    edge = max(edge, q * q * saturate(1.0 - dot(face, other)));
  }
  // At a silhouette the pixel centre can lie outside the triangle, and on a face seen edge-on far away.
  let local = v.local * min(1.0, inst.dims.y / max(length(v.local), 1e-9));
  // Cut from solid material like boxes are, so patterns take it for one with its extents.
  let reach = vec3f(hulls[h.vertices].w, hulls[h.vertices + 1u].w, hulls[h.vertices + 2u].w) * inst.dims.z;
  return finished(inst, MESH_BOX, reach, local, normalize(n), edge, px, v.clip, depthSlope);
}
