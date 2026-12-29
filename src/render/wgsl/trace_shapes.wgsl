// Ray tests for what is drawn. Boxes, spheres and capsules come from the shared module "ray_shapes". All tests share its rule: a ray
// that starts inside a solid does not hit that solid.
//
// The importer provides `drawn: array<Drawn>` and `hulls: array<vec4f>`.
#import "ray_shapes"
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

/// Only worlds that have hulls pay for this loop: the others get a variant of the rays without it (traced.ts).
const HULLS: bool = $HULLS;

/// A hull is what its planes leave over, and so is the part of the ray in it (Cyrus and Beck 1978).
fn rayHull(o: vec3f, d: vec3f, c: vec3f) -> f32 {
  let h = hullRecord(c.x);
  var near = -1e9;
  var far = 1e9;
  for (var f = 0u; f < h.faceCount; f++) {
    let plane = hulls[h.faces + 2u * f];
    let height = dot(plane.xyz, o) - plane.w * c.z;
    let speed = dot(plane.xyz, d);
    if (abs(speed) < 1e-9) {
      if (height > 0.0) { return -1.0; }
    } else if (speed < 0.0) {
      near = max(near, -height / speed);
    } else {
      far = min(far, -height / speed);
    }
    if (near > far || far < 0.0) { return -1.0; }
  }
  return select(-1.0, near, near >= 0.0);
}

/// Distance to a record of a shape that collides as it is drawn, negative for a miss.
fn raySolid(o: vec3f, d: vec3f, r: Drawn) -> f32 {
  let q = rotationOf(r);
  let lo = qrotInv(q, o - r.a);
  let ld = qrotInv(q, d);
  switch (r.kind) {
    case MESH_BOX: { return rayBox(lo, ld, r.c).w; }
    case MESH_SPHERE: { return raySphere(lo, ld, r.c.x).w; }
    case MESH_CAPSULE: { return rayCapsule(lo, ld, r.c.x, r.c.y).w; }
    case MESH_CYLINDER: { return rayCylinder(lo, ld, r.c.x, r.c.y); }
    default: {
      if (HULLS && r.kind == MESH_HULL) { return rayHull(lo, ld, r.c); }
      return -1.0;
    }
  }
}

/// The same for all records.
fn rayDrawn(o: vec3f, d: vec3f, r: Drawn) -> f32 {
  let kind = kindOf(r);
  if (isTriangle(kind)) { return rayTriangle(o, d, r, kind == KIND_FACET); }
  if (kind != MESH_TORUS && kind != MESH_COIL) { return raySolid(o, d, r); }
  let q = rotationOf(r);
  return rayWire(qrotInv(q, o - r.a), qrotInv(q, d), r.c, kind == MESH_COIL);
}
