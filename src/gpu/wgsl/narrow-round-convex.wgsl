#import "convex"
#import "convex-pair"
// A ball or a capsule against a hull or a cylinder.

/// Halvings of the core of a capsule to find its point closest to a cylinder.
const BISECTIONS: u32 = 14u;

fn againstPolyhedron(a: Shape, b: Shape, tolerance: f32) {
  facesOfSecond(a, b, 0.0, NONE, 0.0);
  if (apart) { return; }
  if (a.h > 0.0) { sideAgainstEdges(a, b, tolerance); }
  if (apart) { return; }
  // Edges, and corners as their ends.
  for (var e = 0u; e < b.E; e++) {
    let edge = edgeOf(b, e);
    let half = 0.5 * (cornerOf(b, edge.y) - cornerOf(b, edge.x));
    let mid = cornerOf(b, edge.x) + half;
    let st = closest(a.c - mid, a.h * a.a, half);
    offerCore(a, b, st.x * a.h, mid + st.y * half);
    if (apart) { return; }
  }
}

/// The direction from the core of a at s towards a point of b.
fn offerCore(a: Shape, b: Shape, s: f32, q: vec3f) {
  let core = a.c + s * a.a;
  let d = q - core;
  offerPoint(a, b, 0.0, d, core + a.r * d / max(length(d), 1e-20), q, SIDE);
}

/// The point of a cylinder closest to one outside of it.
fn nearestOn(b: Shape, p: vec3f) -> vec3f {
  let d = p - b.c;
  let t = dot(d, b.a);
  let w = d - t * b.a;
  return b.c + clamp(t, -b.h, b.h) * b.a + min(1.0, b.r / max(length(w), 1e-20)) * w;
}

fn againstCylinder(a: Shape, b: Shape) {
  for (var k = 0u; k < 2u; k++) {
    let end = select(-1.0, 1.0, k == 1u);
    if (offer(separationOf(a, b, end * b.a), 0.0, end * b.a, FACE)) { best.owner = 1u; best.i = -i32(end); }
  }
  if (apart) { return; }
  // The core of a capsule may lie deep in the cylinder.
  if (a.h > 0.0) {
    for (var k = 0u; k < 2u; k++) {
      let end = select(-1.0, 1.0, k == 1u);
      var s = 0.0;
      let rim = rimToSegment(b, end, a.c, a.h * a.a, &s);
      if (rim.good) { offerCore(a, b, s * a.h, rim.p); }
    }
  }
  sides(a, b, 0.0);
  if (apart) { return; }
  // The distance to a convex shape along a line has one minimum, which lies where the way to the closest point is across the line.
  var lo = -a.h;
  var hi = a.h;
  var s = 0.0;
  if (a.h > 0.0) {
    for (var round = 0u; round < BISECTIONS; round++) {
      s = 0.5 * (lo + hi);
      let core = a.c + s * a.a;
      if (dot(nearestOn(b, core) - core, a.a) > 0.0) { lo = s; } else { hi = s; }
    }
  }
  offerCore(a, b, s, nearestOn(b, a.c + s * a.a));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let ab = otherPair(id.x);
  if (ab.x == NONE) { return; }
  let shapeA = colliders[ab.x].shape;
  let shapeB = colliders[ab.y].shape;
  let isA = shapeA == SHAPE_SPHERE || shapeA == SHAPE_CAPSULE;
  if (!isA && shapeB != SHAPE_SPHERE && shapeB != SHAPE_CAPSULE) { return; }
  let otherShape = select(shapeA, shapeB, isA);
  if (otherShape != SHAPE_HULL && otherShape != SHAPE_CYLINDER) { return; }
  let turned = !isA;
  let other = select(ab.y, ab.x, turned);
  var pair = pairOf(ab.x, ab.y);
  var a: Shape;
  var b: Shape;
  for (var look = 0u; look <= MEETING_PASSES; look++) {
    let at = placePair(pair);
    if (!at.near) { return; }
    a = placeRound(select(ab.x, ab.y, turned), select(at.qA, at.qB, turned), select(at.centreA, at.centreB, turned));
    let q = select(at.qB, at.qA, turned);
    let centre = select(at.centreB, at.centreA, turned);
    begin(pair.margin);
    if (otherShape == SHAPE_HULL) {
      b = placePolyhedron(other, q, centre, 0u);
      againstPolyhedron(a, b, toleranceFor(a, b));
    } else {
      b = placeRound(other, q, centre);
      againstCylinder(a, b);
    }
    if (apart || best.score < -1e29) { return; }
    if (look == MEETING_PASSES || !moveOn(&pair, best.separation, select(best.n, -best.n, turned))) { break; }
  }

  let n = best.n;
  let t = dot(n, a.a);
  if (best.way != RIM && a.h > 0.0 && t * t < 0.01) { lineOn(a, b, 1.0, n); }
  if (candidates == 0u) {
    var p = best.p;
    if (best.way == FACE) { p = a.c + select(sign(t) * a.h, 0.0, abs(t) < 1e-4) * a.a + a.r * n; }
    put(p, -best.separation, 256u);
  }
  emitChosen(pair, n, turned, findPrevious(ab.x, ab.y));
}
