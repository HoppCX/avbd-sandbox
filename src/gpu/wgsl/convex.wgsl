#import "contact-emit"
#import "hull"
// Contacts of cylinders and convex hulls, the same way and in the same order as src/cpu/convex.ts, which explains it. Shared by the kernels
// that have to do with them; $POLYHEDRA is how many of the two shapes of a pair can be polyhedra.
//
// Positions are relative to the centre of mass of body A. A normal points from the first shape to the second.

/// How much further a cap may reach on one side than in its middle and still count as lying flat, metres.
const FLAT: f32 = 5e-4;
/// Up to this sine (squared) a cylinder or capsule runs along an edge or another cylinder.
const ALONG: f32 = 0.005;
const ROUNDS: u32 = 5u;

/// One of the two shapes. Corners, faces and edges of a polyhedron are in the arrays below, from `at` times their size on.
struct Shape {
  c: vec3f,
  h: f32,                  // half length along the axis
  a: vec3f,                // unit axis
  r: f32,
  e0: vec3f,               // two directions fixed in the body, across the axis
  size: f32,
  e1: vec3f,
  poly: bool,
  flat_: bool,             // a cylinder; otherwise a core with a radius around it
  box: bool,
  at: u32,
  V: u32, F: u32, E: u32,
  hull: Hull,
}

var<private> corners: array<vec3f, 32 * $POLYHEDRA>;
/// Outward normal and offset.
var<private> faces: array<vec4f, 60 * $POLYHEDRA>;
/// Two corners, the face on the left and the one on the right.
var<private> edges: array<vec4u, 90 * $POLYHEDRA>;

fn cubeSigns(i: u32) -> vec3f { return select(vec3f(-1.0), vec3f(1.0), (vec3u(i) & vec3u(1u, 2u, 4u)) != vec3u(0u)); }

/// A cylinder or something round.
fn placeRound(collider: u32, q: vec4f, centre: vec3f) -> Shape {
  var s: Shape;
  let axes = qmat(q);
  s.c = centre;
  s.a = axes[1];
  s.e0 = axes[0];
  s.e1 = axes[2];
  s.flat_ = colliders[collider].shape == SHAPE_CYLINDER;
  s.h = colliders[collider].half.y;
  s.r = colliders[collider].lp.w;
  s.size = select(s.r, min(s.r, s.h), s.flat_);
  return s;
}

/// A box or a hull, whose parts go to place `at` = 0 or 1 of the arrays.
fn placePolyhedron(collider: u32, q: vec4f, centre: vec3f, at: u32) -> Shape {
  var s: Shape;
  let axes = qmat(q);
  let half = colliders[collider].half.xyz;
  s.c = centre;
  s.poly = true;
  s.at = at;
  s.size = min(half.x, min(half.y, half.z));
  s.box = colliders[collider].shape == SHAPE_BOX;
  if (s.box) {
    s.V = 8u; s.F = 6u; s.E = 12u;
    for (var i = 0u; i < 8u; i++) { corners[at * 32u + i] = centre + axes * (cubeSigns(i) * half); }
    // Face 2 k + 1 looks along axis k, face 2 k against it. Edge 4 k + u + 2 v runs along axis k.
    for (var k = 0u; k < 3u; k++) {
      let along = dot(axes[k], centre);
      faces[at * 60u + 2u * k] = vec4f(-axes[k], half[k] - along);
      faces[at * 60u + 2u * k + 1u] = vec4f(axes[k], half[k] + along);
      let u = (k + 1u) % 3u;
      let v = (k + 2u) % 3u;
      for (var i = 0u; i < 4u; i++) {
        let a = ((i & 1u) << u) | ((i >> 1u) << v);
        let beside = vec2u(2u * u + (i & 1u), 2u * v + (i >> 1u));
        edges[at * 90u + 4u * k + i] = vec4u(a, a | (1u << k), select(beside.yx, beside, i == 0u || i == 3u));
      }
    }
    return s;
  }
  s.hull = hullAt(colliders[collider].hull, colliders[collider].sizes);
  s.V = s.hull.V; s.F = s.hull.F; s.E = s.hull.E;
  for (var i = 0u; i < s.V; i++) { corners[at * 32u + i] = centre + axes * hullVertex(s.hull, i); }
  for (var f = 0u; f < s.F; f++) {
    let plane = hullPlane(s.hull, f);
    let n = axes * plane.xyz;
    faces[at * 60u + f] = vec4f(n, plane.w + dot(n, centre));
  }
  for (var e = 0u; e < s.E; e++) { edges[at * 90u + e] = hullEdge(s.hull, e); }
  return s;
}

fn cornerOf(s: Shape, i: u32) -> vec3f { return corners[s.at * 32u + i]; }
fn faceOf(s: Shape, f: u32) -> vec4f { return faces[s.at * 60u + f]; }
fn edgeOf(s: Shape, e: u32) -> vec4u { return edges[s.at * 90u + e]; }

/// The corners of a face in turn, counterclockwise from outside. `fan` comes from loopOf.
fn loopOf(s: Shape, f: u32) -> vec2u {
  if (s.box) { return vec2u(f, 2u); }
  return hullFan(s.hull, f);
}
fn loopCorner(s: Shape, fan: vec2u, k: u32) -> u32 {
  if (!s.box) { return hullCorner(s.hull, fan, k); }
  let axis = fan.x >> 1u;
  let up = fan.x & 1u;
  let i = select(3u - k, k, up == 1u);          // (0,0), (1,0), (1,1), (0,1) from in front of the upper face
  let u = u32(i == 1u || i == 2u);
  return (up << axis) | (u << ((axis + 1u) % 3u)) | ((i >> 1u) << ((axis + 2u) % 3u));
}

/// The most that n . x becomes on the shape, for a unit vector n.
fn reachOf(s: Shape, n: vec3f) -> f32 {
  if (s.poly) {
    var most = -1e30;
    for (var i = 0u; i < s.V; i++) { most = max(most, dot(n, corners[s.at * 32u + i])); }
    return most;
  }
  let t = dot(n, s.a);
  return dot(n, s.c) + abs(t) * s.h + s.r * select(1.0, sqrt(max(0.0, 1.0 - t * t)), s.flat_);
}
fn separationOf(a: Shape, b: Shape, n: vec3f) -> f32 { return -reachOf(b, -n) - reachOf(a, n); }

const FACE: u32 = 0u;
const EDGES: u32 = 1u;
const SIDE: u32 = 2u;      // the side of something round, which may lie along the other
const RIM: u32 = 3u;       // one point, for certain

struct Best {
  score: f32,
  separation: f32,
  n: vec3f,
  way: u32,
  owner: u32,              // FACE: 0 on the first shape, 1 on the second
  i: i32,                  // and which; EDGES: one on each
  j: i32,
  p: vec3f,                // SIDE and RIM: where they touch, on the first shape
}
var<private> best: Best;
var<private> gap: f32;     // the largest at which contacts are wanted
var<private> apart: bool;

fn begin(margin: f32) {
  best.score = -1e30;
  gap = margin;
  apart = false;
  candidates = 0u;
}

fn offer(s: f32, handicap: f32, n: vec3f, way: u32) -> bool {
  if (s > gap) { apart = true; }
  if (!(s - handicap > best.score)) { return false; }
  best.score = s - handicap;
  best.separation = s;
  best.n = n;
  best.way = way;
  return true;
}

/// Offers the direction of `toward`, with p on the first shape and q on the second as the points that touch.
fn offerPoint(a: Shape, b: Shape, handicap: f32, toward: vec3f, p: vec3f, q: vec3f, way: u32) {
  let l = length(toward);
  if (!(l > 1e-9)) { return; }
  let n = toward / l;
  // p and q belong to the shapes, so these cannot be further apart than the points are.
  if (dot(n, q - p) - handicap <= best.score) { return; }
  if (offer(separationOf(a, b, n), handicap, n, way)) { best.p = p; }
}

/// Closest parameters in [-1, 1] on two segments ca + s ea and cb + t eb, r = ca - cb. The middle of the overlap when they are parallel.
fn closest(r: vec3f, ea: vec3f, eb: vec3f) -> vec2f {
  let a = dot(ea, ea);
  let e = dot(eb, eb);
  let b = dot(ea, eb);
  let c = dot(ea, r);
  let f = dot(eb, r);
  let det = a * e - b * b;
  let crossing = det > 1e-5 * a * e;
  var s = 0.0;
  var t = 0.0;
  if (crossing) { s = clamp((b * f - c * e) / det, -1.0, 1.0); }
  else if (a > 0.0) {
    let mid = -c / a;
    let wide = sqrt(e / a);
    let lo = max(-1.0, mid - wide);
    let hi = min(1.0, mid + wide);
    s = select(clamp(mid, -1.0, 1.0), 0.5 * (lo + hi), lo <= hi);
  }
  if (e > 0.0) {
    t = clamp((b * s + f) / e, -1.0, 1.0);
    if (crossing) { s = clamp((b * t - c) / a, -1.0, 1.0); }
  }
  return vec2f(s, t);
}

fn facesOfSecond(a: Shape, b: Shape, handicap: f32, favoured: u32, bonus: f32) {
  for (var f = 0u; f < b.F; f++) {
    let plane = faceOf(b, f);
    if (offer(-plane.w - reachOf(a, -plane.xyz), handicap - select(0.0, bonus, f == favoured), -plane.xyz, FACE)) {
      best.owner = 1u;
      best.i = i32(f);
    }
    if (apart) { return; }
  }
}

/// The side of a cylinder, or a core with its radius, against the edges of a polyhedron.
fn sideAgainstEdges(a: Shape, b: Shape, handicap: f32) {
  for (var e = 0u; e < b.E; e++) {
    let edge = edgeOf(b, e);
    let left = faceOf(b, edge.z).xyz;
    let right = faceOf(b, edge.w).xyz;
    let l = dot(left, a.a);
    let m = dot(right, a.a);
    if (l * m >= 0.0) { continue; }  // no direction across the axis has this edge in front
    let n = normalize(left * m - right * l) * select(1.0, -1.0, m > 0.0);
    let from_ = cornerOf(b, edge.x);
    let half = 0.5 * (cornerOf(b, edge.y) - from_);
    if (!offer(dot(n, from_ - a.c) - a.r, handicap, n, SIDE)) { continue; }
    if (apart) { return; }
    let st = closest(a.c + a.r * n - from_ - half, a.h * a.a, half);
    best.p = a.c + a.r * n + st.x * a.h * a.a;
  }
}

/// A point of the rim around the cap at `end` = -1 or 1.
struct Rim {
  p: vec3f,
  good: bool,
  w: vec3f,                // unit direction from the axis
  t: vec3f,                // along the rim
}
fn onRim(a: Shape, end: f32, towards: vec3f) -> Rim {
  let centre = a.c + end * a.h * a.a;
  let d = towards - centre;
  let across = d - dot(d, a.a) * a.a;
  let l = length(across);
  let w = across / max(l, 1e-20);
  return Rim(centre + a.r * w, l > 1e-5 * a.r, w, cross(a.a, w));
}

/// Closest points of a rim and a segment m + t h, by replacing the rim with its tangent again and again. `t` is where to begin and what comes out.
fn rimToSegment(a: Shape, end: f32, m: vec3f, h: vec3f, t: ptr<function, f32>) -> Rim {
  let h2 = dot(h, h);
  var rim: Rim;
  for (var round = 0u; round < ROUNDS; round++) {
    rim = onRim(a, end, m + *t * h);
    if (!rim.good || h2 == 0.0) { return rim; }
    let r = m - rim.p;
    let b = dot(h, rim.t);
    let det = h2 - b * b;
    // Along the tangent the rim bends away, so the point stays where it is closest to the present one.
    *t = clamp(select(-dot(h, r) / h2, (b * dot(rim.t, r) - dot(h, r)) / max(det, 1e-30), det > 1e-3 * h2), -1.0, 1.0);
  }
  return onRim(a, end, m + *t * h);
}

/// Offers a direction at a point of the rim of a, turned outwards, if it lies between those of the cap and the side.
fn offerAtRim(a: Shape, b: Shape, end: f32, rim: Rim, handicap: f32, n: vec3f, q: vec3f) {
  let out = dot(n, rim.w);
  let up = end * dot(n, a.a);
  if (out * up < 0.0) { return; }
  offerPoint(a, b, handicap, select(n, -n, out + up < 0.0), rim.p, q, RIM);
}

/// Two axes with something round about them: along the shortest way between the segments, and across both.
fn sides(a: Shape, b: Shape, handicap: f32) {
  let d = b.c - a.c;
  let st = closest(-d, a.h * a.a, b.h * b.a) * vec2f(a.h, b.h);
  let onA = a.c + st.x * a.a;
  let onB = b.c + st.y * b.a;
  let c = cross(a.a, b.a);
  if (a.h > 0.0 && b.h > 0.0 && dot(c, c) > 1e-5) { offerSide(a, b, handicap, onA, onB, select(c, -c, dot(c, d) < 0.0)); }
  let w = onB - onA;
  if (a.flat_) { offerSide(a, b, handicap, onA, onB, w - dot(w, a.a) * a.a); }
  if (b.flat_) { offerSide(a, b, handicap, onA, onB, w - dot(w, b.a) * b.a); }
}
fn offerSide(a: Shape, b: Shape, handicap: f32, onA: vec3f, onB: vec3f, toward: vec3f) {
  let n = toward / max(length(toward), 1e-20);
  offerPoint(a, b, handicap, toward, onA + a.r * n, onB - b.r * n, SIDE);
}

// ---------------------------------------------------------------------------------------------------------------------------
// Points

const MOST: u32 = $CANDIDATES;
/// The point on the first shape, and how deep it is.
var<private> found: array<vec4f, MOST>;
var<private> names: array<u32, MOST>;
var<private> candidates: u32;

fn put(p: vec3f, depth: f32, name: u32) {
  if (depth < -gap || candidates >= MOST) { return; }
  found[candidates] = vec4f(p, depth);
  names[candidates] = name;
  candidates++;
}

/// Unit outward normal and offset of a plane, and how far along n it lies over a point.
fn over(plane: vec4f, n: vec3f, p: vec3f) -> f32 { return (plane.w - dot(plane.xyz, p)) / dot(plane.xyz, n); }

/// The face that looks against n most directly.
fn opposed(b: Shape, n: vec3f) -> u32 {
  var face = 0u;
  var least = 2.0;
  for (var f = 0u; f < b.F; f++) {
    let c = dot(faceOf(b, f).xyz, n);
    if (c < least - 1e-5) { least = c; face = f; }
  }
  return face;
}
fn capPlane(a: Shape, end: f32) -> vec4f { return vec4f(end * a.a, end * dot(a.a, a.c) + a.h); }

/// Outward normals of the sides of a face as seen along n, with offsets. `side` is 1 if the face looks along n, -1 if against it.
var<private> walls: array<vec4f, 32>;
var<private> wallCount: u32;
fn wallsOf(b: Shape, f: u32, side: f32, n: vec3f) {
  let fan = loopOf(b, f);
  wallCount = fan.y + 2u;
  var from_ = cornerOf(b, loopCorner(b, fan, 0u));
  for (var k = 0u; k < wallCount; k++) {
    let to = cornerOf(b, loopCorner(b, fan, select(k + 1u, 0u, k + 1u == wallCount)));
    let w = side * cross(to - from_, n);
    let u = w / max(length(w), 1e-20);
    walls[k] = vec4f(u, dot(u, from_));
    from_ = to;
  }
}
fn within(p: vec3f, slack: f32) -> bool {
  for (var k = 0u; k < wallCount; k++) { if (dot(walls[k].xyz, p) > walls[k].w + slack) { return false; } }
  return true;
}

/// The part from x to y of the segment p + s d, 0 <= s <= 1, that is over something, and the walls that end it.
struct Cut { x: f32, y: f32, enter: u32, leave: u32 }
const NOTHING: Cut = Cut(1.0, 0.0, 0u, 0u);

fn clipByWalls(p: vec3f, d: vec3f, slack: f32) -> Cut {
  var cut = Cut(0.0, 1.0, 0u, 0u);
  for (var k = 0u; k < wallCount; k++) {
    let room = walls[k].w + slack - dot(walls[k].xyz, p);
    let way = dot(walls[k].xyz, d);
    if (abs(way) < 1e-9) {
      if (room < 0.0) { return NOTHING; }
      continue;
    }
    let t = room / way;
    if (way < 0.0) { if (t > cut.x) { cut.x = t; cut.enter = k; } }
    else if (t < cut.y) { cut.y = t; cut.leave = k; }
  }
  return cut;
}

/// Four points on the rim of a cap: fixed ones a quarter turn apart, but for a cap that is tilted towards `other` the lowest point of all
/// instead of the nearest of them. `side`: 1 if the cap belongs to the first shape and looks along n, else -1.
var<private> cap: array<vec4f, 4>;
var<private> capNames: vec4u;
fn capPoints(a: Shape, end: f32, other: vec4f, side: f32, n: vec3f) {
  let centre = a.c + end * a.h * a.a;
  // The depth over the cap is linear, so its slope follows from the plane without a difference of large numbers.
  let slope = side * a.r / dot(other.xyz, n);
  let middle = -side * over(other, n, centre);
  let d = vec2f(dot(other.xyz, a.e0), dot(other.xyz, a.e1)) * slope;
  let tilt = length(d);
  var nearest = 4u;
  if (tilt >= FLAT) { nearest = select(select(3u, 1u, d.y > 0.0), select(2u, 0u, d.x > 0.0), abs(d.x) >= abs(d.y)); }
  let base = select(0u, 8u, end > 0.0);
  for (var k = 0u; k < 4u; k++) {
    var u = vec2f(select(select(0.0, -1.0, k == 2u), 1.0, k == 0u), select(select(0.0, -1.0, k == 3u), 1.0, k == 1u));
    if (k == nearest) { u = d / tilt; }
    cap[k] = vec4f(centre + a.r * (u.x * a.e0 + u.y * a.e1), middle + dot(u, d));
    capNames[k] = base + select(k, 4u, k == nearest);
  }
}

/// The part of a segment over a cap when seen along n.
fn clipByCap(b: Shape, end: f32, p: vec3f, d: vec3f, n: vec3f) -> Cut {
  let plane = capPlane(b, end);
  let centre = b.c + end * b.h * b.a;
  // Moved along n into the plane of the cap.
  let o = p + over(plane, n, p) * n - centre;
  let e = d - dot(plane.xyz, d) / dot(plane.xyz, n) * n;
  let a = dot(e, e);
  let r = b.r * 1.001;
  if (a < 1e-14) {
    if (dot(o, o) <= r * r) { return Cut(0.0, 1.0, 0u, 0u); }
    return NOTHING;
  }
  let mid = -dot(o, e) / a;
  let foot = o + mid * e;
  let left = r * r - dot(foot, foot);
  if (left < 0.0) { return NOTHING; }
  let half = sqrt(left / a);
  return Cut(max(0.0, mid - half), min(1.0, mid + half), 0u, 0u);
}
fn overCap(b: Shape, end: f32, p: vec3f, n: vec3f) -> bool {
  let cut = clipByCap(b, end, p, vec3f(0.0), n);
  return cut.x <= cut.y;
}

/// Names of the two ends of a line contact: those of the lowest points of the two caps, so a tilting barrel keeps them.
const LOW: u32 = 4u;
const HIGH: u32 = 12u;

/// Something long lies along something: the side of a cylinder or a capsule on a face, a cap, an edge or another side. `side` is 1 if the long one
/// is the first shape, else -1. Leaves no candidates if they touch in a point only.
fn lineOn(long: Shape, other: Shape, side: f32, n: vec3f) {
  let m = side * n;
  let t = dot(m, long.a);
  var u = m;
  if (long.flat_) { u = (m - t * long.a) / sqrt(max(1e-10, 1.0 - t * t)); }
  let d = 2.0 * long.h * long.a;
  let p = long.c + long.r * u - 0.5 * d;
  if (other.poly) {
    let f = opposed(other, m);
    let plane = faceOf(other, f);
    if (dot(plane.xyz, m) < -0.9995) {
      wallsOf(other, f, -1.0, m);
      lineOnPlane(p, d, plane, clipByWalls(p, d, 2e-4 * min(long.size, other.size)), side, m);
      if (candidates > 0u) { return; }
    }
    // Along an edge? It has to be in front, and parallel.
    var front = NONE;
    var height = 1e30;
    for (var e = 0u; e < other.E; e++) {
      let edge = edgeOf(other, e);
      let from_ = cornerOf(other, edge.x);
      let h = 0.5 * (cornerOf(other, edge.y) - from_);
      let c = dot(h, long.a);
      if (dot(h, h) - c * c > ALONG * dot(h, h)) { continue; }
      let g = dot(from_ + h, m);
      if (g < height) { height = g; front = e; }
    }
    if (front == NONE || height > -reachOf(other, -m) + 0.1 * long.r) { return; }
    let edge = edgeOf(other, front);
    let h = 0.5 * (cornerOf(other, edge.y) - cornerOf(other, edge.x));
    alongside(cornerOf(other, edge.x) + h, h, p, d, side, m);
    return;
  }
  let c = dot(m, other.a);
  if (other.flat_ && c * c > 0.5) {
    let end = select(1.0, -1.0, c > 0.0);
    lineOnPlane(p, d, capPlane(other, end), clipByCap(other, end, p, d, m), side, m);
    return;
  }
  let together = dot(long.a, other.a);
  if (other.h == 0.0 || 1.0 - together * together > ALONG) { return; }
  var v = m;
  if (other.flat_) { v = (m - c * other.a) / sqrt(max(1e-10, 1.0 - c * c)); }
  alongside(other.c - other.r * v, other.h * other.a, p, d, side, m);
}

/// (p + s d) on the long shape, and how far the other surface is from there along m.
fn putOnLine(p: vec3f, d: vec3f, s: f32, height: f32, name: u32, side: f32, m: vec3f) {
  let x = p + s * d;
  put(select(x + height * m, x, side > 0.0), -height, name);
}
fn lineOnPlane(p: vec3f, d: vec3f, plane: vec4f, cut: Cut, side: f32, m: vec3f) {
  if (cut.y - cut.x < 0.02) { return; }
  putOnLine(p, d, cut.x, over(plane, m, p + cut.x * d), LOW, side, m);
  putOnLine(p, d, cut.y, over(plane, m, p + cut.y * d), HIGH, side, m);
}
/// The ends of what the line has in common with a nearly parallel segment c + t h.
fn alongside(c: vec3f, h: vec3f, p: vec3f, d: vec3f, side: f32, m: vec3f) {
  let d2 = dot(d, d);
  let mid = dot(c - p, d) / d2;
  let wide = dot(h, d) / d2;
  let lo = max(0.0, mid - abs(wide));
  let hi = min(1.0, mid + abs(wide));
  if (hi - lo < 0.02) { return; }
  putOnLine(p, d, lo, dot(c + clamp((lo - mid) / wide, -1.0, 1.0) * h - p - lo * d, m), LOW, side, m);
  putOnLine(p, d, hi, dot(c + clamp((hi - mid) / wide, -1.0, 1.0) * h - p - hi * d, m), HIGH, side, m);
}

// ---------------------------------------------------------------------------------------------------------------------------

/// Whether a candidate was a contact in the last step. Those get a head start, or equally good ones would trade places and lose their history.
fn knownBefore(old: u32) -> array<bool, MOST> {
  var known: array<bool, MOST>;
  if (old == NONE) { return known; }
  for (var j = 0u; j < previous[old].count; j++) {
    let name = previous[old].c[j].feature & FEATURE_MASK;
    for (var i = 0u; i < candidates; i++) { if (names[i] == name) { known[i] = true; } }
  }
  return known;
}

/// At most four of the candidates: the deepest, the one furthest from it, and those that add most area on either side.
fn choose(n: vec3f, old: u32) -> u32 {
  var pick = vec4u(0u, 1u, 2u, 3u);
  var count = candidates;
  if (count > 4u) {
    let known = knownBefore(old);
    var extent = 0.0;
    for (var i = 1u; i < candidates; i++) { let d = abs(found[i].xyz - found[0].xyz); extent = max(extent, max(d.x, max(d.y, d.z))); }
    let hair = 1e-3 * extent;
    var top = -1e30;
    for (var i = 0u; i < candidates; i++) {
      let score = found[i].w + select(0.0, 0.1 * params.contactSlop + hair, known[i]);
      if (score > top + hair) { top = score; pick.x = i; }
    }
    let p = found[pick.x].xyz;
    var far = 0.0;
    pick.y = pick.x;
    for (var i = 0u; i < candidates; i++) {
      let r = found[i].xyz - p;
      let score = dot(r, r) * select(1.0, 1.2, known[i]);
      if (score > far * 1.02) { far = score; pick.y = i; }
    }
    let across = cross(n, found[pick.y].xyz - p);
    var hi = 1e-3 * far;
    var lo = -1e-3 * far;
    count = 2u;
    var left = NONE;
    var right = NONE;
    for (var i = 0u; i < candidates; i++) {
      if (i == pick.x || i == pick.y) { continue; }
      let s = dot(across, found[i].xyz - p) * select(1.0, 1.1, known[i]);
      if (s > hi * 1.02) { hi = s; left = i; }
      else if (s < lo * 1.02) { lo = s; right = i; }
    }
    if (left != NONE) { pick[count] = left; count++; }
    if (right != NONE) { pick[count] = right; count++; }
  }
  for (var i = 0u; i < count; i++) {
    let c = found[pick[i]];
    points[i] = vec4f(c.xyz - 0.5 * c.w * n, c.w);
    features[i] = names[pick[i]];
  }
  return count;
}

/// `turned`: the first shape belongs to body B.
fn emitChosen(pair: Pair, n: vec3f, turned: bool, old: u32) {
  if (candidates == 0u) { return; }
  let count = choose(n, old);
  emitManifold(pair, select(n, -n, turned), count, old);
}
