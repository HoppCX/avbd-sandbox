// Exact tests of rays against boxes and the simplest shapes. For whole scenes see "raycast".
struct Ray {
  o: vec3f,
  tMin: f32,
  d: vec3f,                // unit length
  tMax: f32,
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
