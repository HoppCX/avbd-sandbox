// Ray queries against the physics scene: exact ray-shape tests and stackless walks of the broadphase tree.
// Import with `#import "raycast"`. The importer provides the data through four functions, so it is free to choose its bindings and,
// for example, to interpolate poses:
//
//     fn rayNode(i: u32) -> Aabb           node i of the tree buffer
//     fn rayLeaf(i: u32) -> u32            collider index of sorted leaf i
//     fn rayCollider(i: u32) -> Collider
//     fn rayPose(body: u32) -> Pose
//
//     traceClosest(ray, leafCount)         nearest hit in [tMin, tMax]
//     traceAny(ray, leafCount)             is there any hit? For shadows and ambient occlusion.
//
// Surfaces are one-sided. A ray that starts inside a shape does not hit that shape, so a camera inside a boulder still picks what is
// in front of it, and shadow rays leaving slightly interpenetrating bodies cause no acne. Planes are not in the tree; call rayShape on each.
#import "types"
#import "math"
#import "bvh_tree"

struct Ray {
  o: vec3f,
  tMin: f32,
  d: vec3f,                // unit length
  tMax: f32,
}

struct RayHit {
  n: vec3f,                // outward unit normal, world
  t: f32,
  collider: u32,           // NONE = miss
}

const RAY_MISS: vec4f = vec4f(0.0, 0.0, 0.0, -1.0);

/// Reciprocal without infinities, whose products with zero would be NaN on the edges of a slab.
fn raySafeInverse(d: vec3f) -> vec3f {
  return 1.0 / select(d, select(vec3f(-1e-12), vec3f(1e-12), d >= vec3f(0.0)), abs(d) < vec3f(1e-12));
}

/// Near and far planes are chosen by the sign of the direction, not by min and max: an empty box (lo > hi) is then always missed.
fn rayTouchesBox(o: vec3f, inverse: vec3f, tMin: f32, tMax: f32, lo: vec3f, hi: vec3f) -> bool {
  let forward = inverse > vec3f(0.0);
  let near = (select(hi, lo, forward) - o) * inverse;
  let far = (select(lo, hi, forward) - o) * inverse;
  // The factor covers rounding of the two products (Ize 2013), so rays grazing a face are not lost.
  return max(max(near.x, near.y), max(near.z, tMin)) <= min(min(far.x, far.y), min(far.z, tMax)) * (1.0 + 4e-7);
}

// Shape tests work in the shape's frame. They return the normal in xyz and the entry distance in w, or w < 0 for a miss.

fn rayBox(o: vec3f, d: vec3f, half: vec3f) -> vec4f {
  let inverse = raySafeInverse(d);
  let side = select(vec3f(-1.0), vec3f(1.0), inverse > vec3f(0.0));
  let near = (-side * half - o) * inverse;
  let far = (side * half - o) * inverse;
  let t = max(near.x, max(near.y, near.z));
  if (t < 0.0 || t > min(far.x, min(far.y, far.z))) { return RAY_MISS; }
  if (near.x == t) { return vec4f(-side.x, 0.0, 0.0, t); }
  if (near.y == t) { return vec4f(0.0, -side.y, 0.0, t); }
  return vec4f(0.0, 0.0, -side.z, t);
}

/// Measured from the point of closest approach: the textbook discriminant b^2 - c cancels for small, distant spheres.
fn raySphere(o: vec3f, d: vec3f, r: f32) -> vec4f {
  let mid = -dot(o, d);
  let foot = o + mid * d;
  let q = r * r - dot(foot, foot);
  if (q < 0.0) { return RAY_MISS; }
  let s = sqrt(q);
  if (mid - s < 0.0) { return RAY_MISS; }
  return vec4f((foot - s * d) / r, mid - s);
}

/// Capsule along Y = cylinder and two spheres. Outside of the union, the first entry into any of the three is the entry into the whole.
fn rayCapsule(o: vec3f, d: vec3f, r: f32, halfLength: f32) -> vec4f {
  let axis = vec3f(0.0, clamp(o.y, -halfLength, halfLength), 0.0);
  if (dot(o - axis, o - axis) < r * r) { return RAY_MISS; }
  var best = RAY_MISS;
  let cap = vec3f(0.0, halfLength, 0.0);
  let above = raySphere(o - cap, d, r);
  let below = raySphere(o + cap, d, r);
  if (above.w >= 0.0) { best = above; }
  if (below.w >= 0.0 && (best.w < 0.0 || below.w < best.w)) { best = below; }
  let a = dot(d.xz, d.xz);
  if (a > 1e-12) {
    let mid = -dot(o.xz, d.xz) / a;
    let foot = o + mid * d;
    let q = r * r - dot(foot.xz, foot.xz);
    if (q >= 0.0) {
      let s = sqrt(q / a);
      let p = foot - s * d;
      if (mid - s >= 0.0 && abs(p.y) <= halfLength && (best.w < 0.0 || mid - s < best.w)) {
        best = vec4f(p.x / r, 0.0, p.z / r, mid - s);
      }
    }
  }
  return best;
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
