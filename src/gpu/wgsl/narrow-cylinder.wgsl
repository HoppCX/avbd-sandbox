#import "convex"
#import "convex-pair"
// A cylinder against a box, a hull or another cylinder.

fn cornersAndSide(a: Shape, b: Shape, hair: f32) {
  // Corners, and with them the edges that run along the cylinder.
  for (var i = 0u; i < b.V; i++) {
    let q = cornerOf(b, i);
    let d = q - a.c;
    let t = dot(d, a.a);
    let w = d - t * a.a;
    offerPoint(a, b, hair, w, a.c + clamp(t, -a.h, a.h) * a.a + a.r * w / max(length(w), 1e-20), q, SIDE);
    if (apart) { return; }
  }
}

fn rimsAgainstEdges(a: Shape, b: Shape, handicap: f32) {
  for (var k = 0u; k < 2u * b.E; k++) {
    let end = select(-1.0, 1.0, (k & 1u) == 1u);
    let edge = edgeOf(b, k >> 1u);
    let half = 0.5 * (cornerOf(b, edge.y) - cornerOf(b, edge.x));
    let mid = cornerOf(b, edge.x) + half;
    let h2 = dot(half, half);
    var t = clamp(dot(a.c + end * a.h * a.a - mid, half) / h2, -1.0, 1.0);
    let rim = rimToSegment(a, end, mid, half, &t);
    if (!rim.good) { continue; }
    let q = mid + t * half;
    var n = cross(half, rim.t);
    if (abs(t) == 1.0 || dot(n, n) < 1e-3 * h2) { n = q - rim.p; }
    offerAtRim(a, b, end, rim, handicap, n, q);
    if (apart) { return; }
  }
}

/// Rims of a against the side of b. `turned`: a is the second shape of the pair.
fn rimsAgainstSide(a: Shape, b: Shape, turned: bool, handicap: f32) {
  for (var k = 0u; k < 2u; k++) {
    let end = select(-1.0, 1.0, k == 1u);
    var t = clamp(dot(a.c + end * a.h * a.a - b.c, b.a) / b.h, -1.0, 1.0);
    let rim = rimToSegment(a, end, b.c, b.h * b.a, &t);
    if (!rim.good) { continue; }
    // Across the axis of b, from the rim to it.
    let d = b.c - rim.p;
    let s = dot(d, b.a);
    let w = d - s * b.a;
    let q = b.c + clamp(-s, -b.h, b.h) * b.a - b.r * w / max(length(w), 1e-20);
    if (turned) { offerPoint(b, a, handicap, -w, q, rim.p, RIM); } else { offerPoint(a, b, handicap, w, rim.p, q, RIM); }
    if (apart) { return; }
  }
}

fn rimsAgainstRims(a: Shape, b: Shape, handicap: f32) {
  for (var k = 0u; k < 8u; k++) {
    let i = select(-1.0, 1.0, (k & 4u) != 0u);
    let j = select(-1.0, 1.0, (k & 2u) != 0u);
    // Two rims can be close in two places, one on either side of the line between the centres.
    let side = select(-1.0, 1.0, (k & 1u) != 0u);
    var onA = onRim(a, i, b.c + j * b.h * b.a);
    if (!onA.good) { onA.w = a.e0; onA.t = a.e1; }
    var x = a.c + i * a.h * a.a + a.r * (onA.w + side * onA.t);
    var onB: Rim;
    for (var round = 0u; round < 2u * ROUNDS; round++) {
      onB = onRim(b, j, x);
      if (!onB.good) { break; }
      onA = onRim(a, i, onB.p);
      if (!onA.good) { break; }
      // Where the two tangents come closest.
      let c = dot(onA.t, onB.t);
      let d = onB.p - onA.p;
      let det = 1.0 - c * c;
      let step = select(0.0, clamp((dot(d, onA.t) - c * dot(d, onB.t)) / max(det, 1e-30), -a.r, a.r), det > 1e-3);
      x = onA.p + step * onA.t;
    }
    if (!onA.good || !onB.good) { continue; }
    var n = cross(onB.t, onA.t);
    if (dot(n, n) < 1e-3) { n = onB.p - onA.p; }
    offerAtRim(a, b, i, onA, handicap, n, onB.p);
    if (apart) { return; }
  }
}

/// A cap of a, the first shape, on the face of b that looks against it.
fn capFace(a: Shape, end: f32, b: Shape, n: vec3f) {
  let f = opposed(b, n);
  let plane = faceOf(b, f);
  if (dot(plane.xyz, n) > -0.05) { return; }
  wallsOf(b, f, -1.0, n);
  capPoints(a, end, plane, 1.0, n);
  let slack = 2e-4 * min(a.size, b.size);
  for (var k = 0u; k < 4u; k++) { if (within(cap[k].xyz, slack)) { put(cap[k].xyz, cap[k].w, capNames[k]); } }
  if (candidates == 4u) { return; }
  let own = capPlane(a, end);
  let fan = loopOf(b, f);
  for (var k = 0u; k < fan.y + 2u; k++) {
    let p = cornerOf(b, loopCorner(b, fan, k));
    let d = cornerOf(b, loopCorner(b, fan, select(k + 1u, 0u, k == fan.y + 1u))) - p;
    let cut = clipByCap(a, end, p, d, n);
    if (cut.x > cut.y) { continue; }
    let first = p + cut.x * d;
    var depth = over(own, n, first);
    put(first + depth * n, depth, select(128u | (k << 1u), 64u | k, cut.x == 0.0));
    if (cut.y < 1.0 && cut.y > cut.x) {
      let last = p + cut.y * d;
      depth = over(own, n, last);
      put(last + depth * n, depth, 129u | (k << 1u));
    }
  }
}

fn capCap(a: Shape, i: f32, b: Shape, j: f32, n: vec3f) {
  let onA = capPlane(a, i);
  let onB = capPlane(b, j);
  capPoints(a, i, onB, 1.0, n);
  for (var k = 0u; k < 4u; k++) { if (overCap(b, j, cap[k].xyz, n)) { put(cap[k].xyz, cap[k].w, capNames[k]); } }
  if (candidates == 4u) { return; }
  let before = candidates;
  capPoints(b, j, onA, -1.0, n);
  var inside = 0u;
  for (var k = 0u; k < 4u; k++) {
    if (!overCap(a, i, cap[k].xyz, n)) { continue; }
    inside++;
    put(cap[k].xyz + cap[k].w * n, cap[k].w, 32u | capNames[k]);
  }
  if (inside == 4u && candidates - before == 4u) {
    // The smaller cap is held by its own four points alone.
    for (var k = 0u; k < 4u; k++) { found[k] = found[before + k]; names[k] = names[before + k]; }
    candidates = 4u;
    return;
  }
  // Where the rims cross, in the plane of the cap of a.
  let centre = a.c + i * a.h * a.a;
  var d = b.c + j * b.h * b.a - centre;
  d -= dot(d, a.a) * a.a;
  let l = length(d);
  if (l <= 1e-6 * a.r) { return; }
  d /= l;
  let m = (l * l + a.r * a.r - b.r * b.r) / (2.0 * l);
  let w2 = a.r * a.r - m * m;
  if (w2 < 0.0) { return; }
  let s = cross(a.a, d) * sqrt(w2);
  // Of caps that are tilted against each other this is only roughly true.
  for (var k = 0u; k < 2u; k++) {
    let p = centre + m * d + select(-s, s, k == 1u);
    if (overCap(b, j, p, n)) { put(p, -over(onB, n, p), 64u + k); }
  }
}

fn facesAndCaps(a: Shape, b: Shape, poly: bool, tolerance: f32) {
  if (poly) { facesOfSecond(a, b, 0.0, NONE, 0.0); }
  for (var k = 0u; k < 2u; k++) {
    let end = select(-1.0, 1.0, k == 1u);
    let n = end * a.a;
    if (offer(separationOf(a, b, n), select(0.0, 0.5 * tolerance, poly), n, FACE)) { best.owner = 0u; best.i = i32(end); }
    if (poly) { continue; }
    let m = end * b.a;
    if (offer(separationOf(a, b, m), 0.5 * tolerance, m, FACE)) { best.owner = 1u; best.i = -i32(end); }
  }
}

/// Every direction but those of the faces and caps.
fn besideFaces(a: Shape, b: Shape, poly: bool, tolerance: f32, hair: f32) {
  if (poly) { sideAgainstEdges(a, b, tolerance); } else { sides(a, b, hair); }
  if (apart) { return; }
  if (poly) { cornersAndSide(a, b, hair); } else { rimsAgainstSide(a, b, false, tolerance); }
  if (apart) { return; }
  if (poly) { rimsAgainstEdges(a, b, tolerance); } else { rimsAgainstSide(b, a, true, tolerance); }
  if (apart || poly) { return; }
  rimsAgainstRims(a, b, tolerance);
}

/// The contacts along the best normal, if there is more than one point.
fn pointsAlong(a: Shape, b: Shape, poly: bool) {
  if (best.way == RIM) { return; }
  let n = best.n;
  let t = dot(n, a.a);
  if (t * t <= 0.5) { lineOn(a, b, 1.0, n); return; }
  let end = select(-1.0, 1.0, t > 0.0);
  let c = dot(n, b.a);
  if (poly) { capFace(a, end, b, n); }
  else if (c * c > 0.5) { capCap(a, end, b, select(1.0, -1.0, c > 0.0), n); }
  else { lineOn(b, a, -1.0, n); }
}

/// The deepest point, as one on the first shape, of the shape that does not own the best face.
fn outermost(a: Shape, b: Shape, poly: bool) -> vec3f {
  let n = best.n;
  let ownsA = best.owner == 0u;
  if (ownsA && poly) {
    var p = vec3f(0.0);
    var most = -1e30;
    for (var i = 0u; i < b.V; i++) {
      let q = cornerOf(b, i);
      if (-dot(n, q) > most) { most = -dot(n, q); p = q; }
    }
    return p - best.separation * n;
  }
  let m = select(n, -n, ownsA);
  let centre = select(a.c, b.c, ownsA);
  let axis = select(a.a, b.a, ownsA);
  let t = dot(m, axis);
  let along = select(sign(t), 0.0, abs(t) < 1e-4) * select(a.h, b.h, ownsA);
  let w = m - t * axis;
  let p = centre + along * axis + select(a.r, b.r, ownsA) * select(vec3f(0.0), w / max(length(w), 1e-20), dot(w, w) > 1e-10);
  return select(p, p - best.separation * n, ownsA);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let ab = otherPair(id.x);
  if (ab.x == NONE) { return; }
  let shapeA = colliders[ab.x].shape;
  let shapeB = colliders[ab.y].shape;
  let isA = shapeA == SHAPE_CYLINDER;
  if (!isA && shapeB != SHAPE_CYLINDER) { return; }
  let otherShape = select(shapeA, shapeB, isA);
  if (otherShape != SHAPE_BOX && otherShape != SHAPE_HULL && otherShape != SHAPE_CYLINDER) { return; }
  // The cylinder comes first.
  let turned = !isA;
  let first = select(ab.x, ab.y, turned);
  let second = select(ab.y, ab.x, turned);
  let poly = otherShape != SHAPE_CYLINDER;
  var pair = pairOf(ab.x, ab.y);
  var a: Shape;
  var b: Shape;
  var tolerance: f32;
  var face: Best;
  var beside = false;
  // Looks at the pair where it is, moves it on to where it meets, and looks beside the best face if nothing lies over that.
  for (var look = 0u; look <= MEETING_PASSES + 1u; look++) {
    if (!beside) {
      let at = placePair(pair);
      if (!at.near) { return; }
      a = placeRound(first, select(at.qA, at.qB, turned), select(at.centreA, at.centreB, turned));
      let q = select(at.qB, at.qA, turned);
      let centre = select(at.centreB, at.centreA, turned);
      if (poly) { b = placePolyhedron(second, q, centre, 0u); } else { b = placeRound(second, q, centre); }
      tolerance = toleranceFor(a, b);
      begin(pair.margin);
      facesAndCaps(a, b, poly, tolerance);
      if (apart) { return; }
    }
    besideFaces(a, b, poly, tolerance, 1e-4 * min(a.size, b.size));
    if (apart) { return; }
    if (!beside && look < MEETING_PASSES && moveOn(&pair, best.separation, select(best.n, -best.n, turned))) { continue; }

    pointsAlong(a, b, poly);
    if (candidates > 0u) { break; }
    if (best.way != FACE && (!beside || best.separation >= face.separation - 2.0 * tolerance)) {
      put(best.p, -best.separation, 256u);
      break;
    }
    if (beside) {
      best = face;
      put(outermost(a, b, poly), -best.separation, 256u);
      break;
    }
    // Nothing lies over the face that was chosen. What touches is beside it, in a direction that was only a little better or worse.
    beside = true;
    face = best;
    best.score = -1e30;
    best.separation = -1e30;
  }
  emitChosen(pair, best.n, turned, findPrevious(ab.x, ab.y));
}
