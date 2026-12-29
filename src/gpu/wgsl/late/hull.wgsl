// The record of a hull (packHull in src/math/hull.ts), read from behind the colliders in their buffer. The importer declares
// `colliders: array<Collider>`; an index is in vec4f from the start of it.

fn hullVec(at: u32) -> vec4f {
  let i = at / 5u;
  switch (at % 5u) {
    case 0u: { return colliders[i].lp; }
    case 1u: { return colliders[i].lq; }
    case 2u: { return colliders[i].half; }
    case 3u: { return bitcast<vec4f>(vec4u(colliders[i].body, colliders[i].shape, colliders[i].groupMask, colliders[i].family)); }
    default: { return vec4f(colliders[i].friction, bitcast<vec2f>(vec2u(colliders[i].hull, colliders[i].sizes))); }
  }
}

/// Where the parts of a record begin, and how many there are of each.
struct Hull { vertices: u32, faces: u32, edges: u32, triangles: u32, V: u32, F: u32, E: u32, T: u32 }

fn hullAt(record: u32, sizes: u32) -> Hull {
  let n = (vec4u(sizes) >> vec4u(0u, 8u, 16u, 24u)) & vec4u(0xffu);
  let vertices = record + 1u;
  let faces = vertices + n.x;
  let edges = faces + 2u * n.y;
  return Hull(vertices, faces, edges, edges + n.z, n.x, n.y, n.z, n.w);
}

fn hullVertex(h: Hull, i: u32) -> vec3f { return hullVec(h.vertices + i).xyz; }
/// Outward normal and offset.
fn hullPlane(h: Hull, f: u32) -> vec4f { return hullVec(h.faces + 2u * f); }
/// First triangle and number of triangles of a face.
fn hullFan(h: Hull, f: u32) -> vec2u { return vec2u(hullVec(h.faces + 2u * f + 1u).xy); }
/// Two vertices, the face on the left and the one on the right.
fn hullEdge(h: Hull, e: u32) -> vec4u { return vec4u(hullVec(h.edges + e)); }
/// Vertex k of the loop of a face with the given fan; it has fan.y + 2 of them, counterclockwise from outside.
fn hullCorner(h: Hull, fan: vec2u, k: u32) -> u32 {
  let t = hullVec(h.triangles + fan.x + min(max(k, 1u) - 1u, fan.y - 1u));
  return u32(select(select(t.y, t.z, k == fan.y + 1u), t.x, k == 0u));
}
