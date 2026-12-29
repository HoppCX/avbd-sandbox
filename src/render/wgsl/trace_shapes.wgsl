// Ray tests for what is drawn but never collides, and the walk through the tree that holds it. Boxes, spheres and capsules come from
// the shared module "raycast". All tests share its rule: a ray that starts inside a solid does not hit that solid.
//
// The importer provides `extraNodes: array<Aabb>` and `drawn: array<Drawn>`.
#import "raycast"
#import "render/trace_surface"

/// Range of distances inside the solid cylinder of radius r and half height h around Y; empty (x > y) when missed.
fn cylinderSpan(o: vec3f, d: vec3f, r: f32, h: f32) -> vec2f {
  let inverse = raySafeInverse(d);
  let cap = vec2f(-h - o.y, h - o.y) * inverse.y;
  var span = vec2f(min(cap.x, cap.y), max(cap.x, cap.y));
  let a = dot(d.xz, d.xz);
  let mid = -dot(o.xz, d.xz) / max(a, 1e-12);
  let foot = o.xz + mid * d.xz;
  let q = r * r - dot(foot, foot);
  if (a < 1e-12) { return select(vec2f(1.0, 0.0), span, dot(o.xz, o.xz) < r * r); }
  if (q < 0.0) { return vec2f(1.0, 0.0); }
  let s = sqrt(q / a);
  return vec2f(max(span.x, mid - s), min(span.y, mid + s));
}

fn rayCylinder(o: vec3f, d: vec3f, r: f32, h: f32) -> f32 {
  let span = cylinderSpan(o, d, r, h);
  return select(-1.0, span.x, span.x >= 0.0 && span.x <= span.y);
}

fn torusDistance(p: vec3f, ring: f32, tube: f32) -> f32 { return length(vec2f(length(p.xz) - ring, p.y)) - tube; }

fn wireGap(p: vec3f, dims: vec3f, coil: bool) -> f32 {
  if (coil) { return length(coilAway(p, dims.y, dims.z)) - dims.x; }
  return torusDistance(p, dims.x, dims.y);
}

/// Sphere tracing between the ends of the bounding cylinder. `coil` picks the shape; `thickness` is the radius of tube or wire.
fn rayWire(o: vec3f, d: vec3f, dims: vec3f, coil: bool) -> f32 {
  let thickness = select(dims.y, dims.x, coil);
  let span = select(cylinderSpan(o, d, dims.x + dims.y, dims.y), cylinderSpan(o, d, dims.z + dims.x, dims.y + dims.x), coil);
  if (span.x > span.y || span.y < 0.0) { return -1.0; }
  let eps = 0.03 * thickness;
  var before = -1e9;
  var t = max(span.x, 0.0);
  for (var i = 0; i < 32; i++) {
    let gap = wireGap(o + t * d, dims, coil);
    // Only a ray that is getting closer can hit. One that starts on the surface is leaving it.
    if (gap < eps && gap < before) { return t; }
    before = gap;
    t += max(gap, eps);
    if (t > span.y) { break; }
  }
  return -1.0;
}

/// Moeller and Trumbore 1997, with edges a hair wider than the triangle so that no light leaks between neighbours.
fn rayTriangle(o: vec3f, d: vec3f, tri: Drawn, frontOnly: bool) -> f32 {
  let e1 = tri.b - tri.a;
  let e2 = tri.c - tri.a;
  let p = cross(d, e2);
  let det = dot(e1, p);
  if ((frontOnly && det <= 0.0) || abs(det) < 1e-16) { return -1.0; }
  let s = o - tri.a;
  let u = dot(s, p) / det;
  let q = cross(s, e1);
  let v = dot(d, q) / det;
  if (u < -1e-4 || v < -1e-4 || u + v > 1.0001) { return -1.0; }
  return dot(e2, q) / det;
}

/// Distance to a record, negative for a miss.
fn rayDrawn(o: vec3f, d: vec3f, r: Drawn) -> f32 {
  let kind = kindOf(r);
  if (isTriangle(kind)) { return rayTriangle(o, d, r, kind == KIND_FACET); }
  let q = rotationOf(r);
  let lo = qrotInv(q, o - r.a);
  let ld = qrotInv(q, d);
  switch (kind) {
    case MESH_BOX: { return rayBox(lo, ld, r.c).w; }
    case MESH_SPHERE: { return raySphere(lo, ld, r.c.x).w; }
    case MESH_CAPSULE: { return rayCapsule(lo, ld, r.c.x, r.c.y).w; }
    case MESH_CYLINDER: { return rayCylinder(lo, ld, r.c.x, r.c.y); }
    case MESH_TORUS: { return rayWire(lo, ld, r.c, false); }
    case MESH_COIL: { return rayWire(lo, ld, r.c, true); }
    default: { return -1.0; }
  }
}
