// Ray queries against the physics scene: exact ray-shape tests and stackless walks of the broadphase tree.
// Import with `#import "raycast"`. The importer provides the data through functions, so it is free to choose its bindings and,
// for example, to interpolate poses:
//
//     fn rayNode(i: u32) -> Aabb           node i of the tree buffer
//     fn rayLeaf(i: u32) -> u32            collider index of sorted leaf i
//     fn rayCollider(i: u32) -> Collider
//     fn rayPose(body: u32) -> Pose
//
// and rayHull(), for hulls, by importing "ray_hull" if its collider buffer has their records behind the colliders, or "ray_no_hull".
//
//     traceClosest(ray, leafCount)         nearest hit in [tMin, tMax]
//     traceAny(ray, leafCount)             is there any hit? For shadows and ambient occlusion.
//
// Surfaces are one-sided. A ray that starts inside a shape does not hit that shape, so a camera inside a boulder still picks what is
// in front of it, and shadow rays leaving slightly interpenetrating bodies cause no acne. Planes are not in the tree; call rayShape on each.
#import "types"
#import "math"
#import "bvh_tree"
#import "ray_shapes"

struct RayHit {
  n: vec3f,                // outward unit normal, world
  t: f32,
  collider: u32,           // NONE = miss
}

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

fn rayCylinder(o: vec3f, d: vec3f, r: f32, h: f32) -> vec4f {
  let span = cylinderSpan(o, d, r, h);
  if (span.x < 0.0 || span.x > span.y) { return RAY_MISS; }
  // Through a cap if that is where it crosses the plane of one, which is the later of the two crossings.
  let cap = (-sign(d.y) * h - o.y) * raySafeInverse(d).y;
  if (cap == span.x) { return vec4f(0.0, -sign(d.y), 0.0, span.x); }
  let p = o.xz + span.x * d.xz;
  return vec4f(p.x / r, 0.0, p.y / r, span.x);
}

/// Solid half-space y <= 0 of the plane's frame.
fn rayPlaneLocal(o: vec3f, d: vec3f) -> vec4f {
  if (o.y < 0.0 || d.y >= 0.0) { return RAY_MISS; }
  return vec4f(0.0, 1.0, 0.0, -o.y / d.y);
}

/// Any collider, planes included. World space in, world normal and distance out.
fn rayShape(o: vec3f, d: vec3f, c: Collider, x: Pose) -> vec4f {
  let q = qmul(x.q, c.lq);
  let lo = qrotInv(q, o - x.p.xyz - qrot(x.q, c.lp.xyz));
  let ld = qrotInv(q, d);
  var hit = RAY_MISS;
  switch (c.shape) {
    case SHAPE_BOX: { hit = rayBox(lo, ld, c.half.xyz); }
    case SHAPE_SPHERE: { hit = raySphere(lo, ld, c.lp.w); }
    case SHAPE_CAPSULE: { hit = rayCapsule(lo, ld, c.lp.w, c.half.y); }
    case SHAPE_PLANE: { hit = rayPlaneLocal(lo, ld); }
    case SHAPE_CYLINDER: { hit = rayCylinder(lo, ld, c.lp.w, c.half.y); }
    case SHAPE_HULL: { hit = rayHull(c, lo, ld); }
    default: {}
  }
  return vec4f(qrot(q, hit.xyz), hit.w);
}

/// The walk visits siblings in Morton order when the ray runs towards increasing coordinates and in reverse otherwise. That is near
/// to front-to-back, so the closest hit tends to be found early and shortens the ray for the rest of the walk.
fn traceClosest(ray: Ray, leafCount: u32) -> RayHit {
  var hit = RayHit(vec3f(0.0), ray.tMax, NONE);
  let inverse = raySafeInverse(ray.d);
  let backwards = ray.d.x + ray.d.y + ray.d.z < 0.0;
  let top = treeTop(leafCount);
  var at = TreeCursor(top, 0u);
  while ((at.index << (2u * at.level)) < leafCount) {
    let j = select(at.index, (leafCount >> (2u * at.level)) - 1u - at.index, backwards);
    let node = rayNode(levelStart(leafCount, at.level) + j);
    if (rayTouchesBox(ray.o, inverse, ray.tMin, hit.t, node.lo.xyz, node.hi.xyz)) {
      if (at.level > 0u) {
        at = TreeCursor(at.level - 1u, at.index * 4u);
        continue;
      }
      let i = rayLeaf(j);
      if (i != NONE) {
        let c = rayCollider(i);
        let r = rayShape(ray.o, ray.d, c, rayPose(c.body));
        if (r.w >= ray.tMin && r.w <= hit.t) { hit = RayHit(r.xyz, r.w, i); }
      }
    }
    at = treeSkip(at.level, at.index, top);
  }
  return hit;
}

fn traceAny(ray: Ray, leafCount: u32) -> bool {
  let inverse = raySafeInverse(ray.d);
  let top = treeTop(leafCount);
  var at = TreeCursor(top, 0u);
  while ((at.index << (2u * at.level)) < leafCount) {
    let node = rayNode(levelStart(leafCount, at.level) + at.index);
    if (rayTouchesBox(ray.o, inverse, ray.tMin, ray.tMax, node.lo.xyz, node.hi.xyz)) {
      if (at.level > 0u) {
        at = TreeCursor(at.level - 1u, at.index * 4u);
        continue;
      }
      let i = rayLeaf(at.index);
      if (i != NONE) {
        let c = rayCollider(i);
        let t = rayShape(ray.o, ray.d, c, rayPose(c.body)).w;
        if (t >= ray.tMin && t <= ray.tMax) { return true; }
      }
    }
    at = treeSkip(at.level, at.index, top);
  }
  return false;
}
