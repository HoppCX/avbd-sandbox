// What exactly does a pixel show? The records know every surface in closed form, so points and normals need not be guessed from depth
// differences, which go wrong along edges and in the cracks between bodies, and neither facets nor their edges show in the light.
//
// The importer provides `drawn: array<Drawn>` and `hulls: array<vec4f>`.
#import "render/trace_drawn"
#import "render/hull_record"

const COIL_TURNS: f32 = 14.0;

struct Seen {
  p: vec3f,                // on the true surface
  n: vec3f,                // smooth normal
  facet: vec3f,            // geometric normal, facing the eye
}

/// From the nearest point on the centre line of a helix to p: exact across the wire, close enough along it.
fn coilAway(p: vec3f, h: f32, radius: f32) -> vec3f {
  let pitch = 2.0 * h / COIL_TURNS;
  let phase = atan2(p.z, p.x) / (2.0 * PI);
  let turn = clamp(round((p.y + h) / pitch - phase), 0.0, COIL_TURNS);
  let out = vec3f(p.x, 0.0, p.z) / max(length(p.xz), 1e-9);
  let tangent = normalize(vec3f(-out.z * 2.0 * PI * radius, pitch, out.x * 2.0 * PI * radius));
  let gap = vec3f(p.x, p.y + h - (turn + phase) * pitch, p.z) - out * radius;
  return gap - tangent * dot(gap, tangent);
}

fn seenTriangle(r: Drawn, p: vec3f) -> Seen {
  let m = cross(r.b - r.a, r.c - r.a);
  let facet = m * select(-1.0, 1.0, dot(m, frame.eye.xyz - p) >= 0.0) / max(length(m), 1e-20);
  // Points on the rim of a pixel may lie past the edge, where the plane of this triangle runs under its neighbour.
  var w = saturate(barycentric(r, p));
  w /= w.x + w.y + w.z;
  let n = w.x * unpackNormal(r.kind >> 4u) + w.y * unpackNormal(r.bw) + w.z * unpackNormal(r.cw);
  return Seen(w.x * r.a + w.y * r.b + w.z * r.c, n * select(-1.0, 1.0, dot(n, facet) >= 0.0) / max(length(n), 1e-9), facet);
}

/// The face the point is closest to, among those the eye can see.
fn seenHull(r: Drawn, q: vec4f, local: vec3f, viewer: vec3f) -> Seen {
  let h = hullRecord(r.c.x);
  var best = vec4f(0.0, 1.0, 0.0, -1e9);
  for (var f = 0u; f < h.faceCount; f++) {
    let plane = hulls[h.faces + 2u * f];
    let height = dot(plane.xyz, local) - plane.w * r.c.z;
    if (height > best.w && dot(plane.xyz, viewer) > plane.w * r.c.z) { best = vec4f(plane.xyz, height); }
  }
  if (best.w < -1e8) { best = vec4f(normalize(viewer), 0.0); }
  let n = qrot(q, best.xyz);
  return Seen(r.a + qrot(q, local - best.w * best.xyz), n, n);
}

/// `p` is the point that the depth buffer gives. Source trace.empty is the ground. A piece of torn cloth is no more than a plane there.
fn seenAt(source: u32, p: vec3f) -> Seen {
  let up = vec3f(0.0, 1.0, 0.0);
  if (source == trace.empty) { return Seen(vec3f(p.x, frame.ground.w, p.z), up, up); }
  let r = drawn[source & RECORD_MASK];
  if (pieceOf(source) != 0u) {
    let n = cornerNormalOf(r, pieceOf(source) - 1u) * select(-1.0, 1.0, dot(cornerNormalOf(r, pieceOf(source) - 1u), frame.eye.xyz - p) >= 0.0);
    return Seen(p, n, n);
  }
  let kind = kindOf(r);
  if (isTriangle(kind)) { return seenTriangle(r, p); }
  let q = rotationOf(r);
  let local = qrotInv(q, p - r.a);
  let viewer = qrotInv(q, frame.eye.xyz - r.a);
  var away = local;
  var radius = r.c.x;
  switch (kind) {
    case MESH_BOX: {
      // The face the point is closest to, among those the eye can see.
      let side = select(vec3f(-1.0), vec3f(1.0), viewer >= vec3f(0.0));
      let height = side * local - r.c + select(vec3f(-1e9), vec3f(0.0), side * viewer > r.c);
      let axis = select(select(2u, 1u, height.y >= height.z), 0u, height.x >= max(height.y, height.z));
      var on = clamp(local, -r.c, r.c);
      var n = vec3f(0.0);
      on[axis] = side[axis] * r.c[axis];
      n[axis] = side[axis];
      n = qrot(q, n);
      return Seen(r.a + qrot(q, on), n, n);
    }
    case MESH_CAPSULE: { away.y -= clamp(local.y, -r.c.y, r.c.y); }
    case MESH_CYLINDER: {
      let side = select(-1.0, 1.0, viewer.y >= 0.0);
      if (side * viewer.y > r.c.y && side * local.y - r.c.y > length(local.xz) - r.c.x) {
        return Seen(r.a + qrot(q, vec3f(local.x, side * r.c.y, local.z)), qrot(q, side * up), qrot(q, side * up));
      }
      away.y = 0.0;
    }
    case MESH_TORUS: {
      away -= vec3f(local.x, 0.0, local.z) / max(length(local.xz), 1e-6) * r.c.x;
      radius = r.c.y;
    }
    case MESH_HULL: { return seenHull(r, q, local, viewer); }
    case MESH_COIL: { away = coilAway(local, r.c.y, r.c.z); }
    default: {}
  }
  let n = away / max(length(away), 1e-9);
  return Seen(r.a + qrot(q, local - away + n * radius), qrot(q, n), qrot(q, n));
}
