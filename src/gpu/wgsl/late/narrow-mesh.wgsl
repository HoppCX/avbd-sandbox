#import "contact-emit"
#import "mesh"
// Contacts of a box, sphere or capsule with a triangle of a solid surface. The mirror of src/cpu/triangle.ts and pairTriangle in src/cpu/contacts.ts.
// The kernel is narrow-mesh-plain, or narrow-mesh-convex with cylinders and hulls as well; either has a convexTouch().
//
// A is the shape, B the triangle, and the normal points from A to B as everywhere. A contact names its point on the triangle by the weights of the three
// corners. A corner or an edge belongs to several triangles, of which one answers for it. Positions are relative to the centre of mass of A.

@group(0) @binding(8) var<storage, read> mesh: array<u32>;

/// What comes to an edge of a box at the height of the face beside it, give or take this share of its own radius, slides along that face and does not run
/// into the edge.
const GRAZE: f32 = 0.3;
/// Steps towards the moment at which a gap closes.
const ADVANCES: u32 = 3u;
/// How far ahead, in steps. One is not enough for what is still gathering speed.
const HORIZON: f32 = 2.0;

/// 8 corners of a box, 3 of the triangle, and 3 edges of the one with each of 3 of the other; or 32 corners of a hull and 3 + 3 of the triangle.
const MOST: u32 = $CANDIDATES;
struct Candidate { n: vec3f, depth: f32, at: vec3f, feature: u32, w: vec3f }
var<private> candidates: array<Candidate, MOST>;
var<private> found: u32;
var<private> leading: u32;       // the deepest of them

var<private> tri: array<vec3f, 3>;
var<private> normal: vec3f;
var<private> side: f32;          // the side of the sheet, seen along its normal, on which A belongs
var<private> edges: u32;         // those this triangle answers for
var<private> triangle: u32;
/// What touched the sheet a step ago is not given up before it is so much deeper than its own size: a fast body can outrun the force that is still
/// building up.
var<private> held: f32;
var<private> thick: f32;
var<private> margin: f32;
/// How far the triangle moves in this step as A sees it.
var<private> drift: vec3f;

fn propose(n: vec3f, at: vec3f, w: vec3f, depth: f32, feature: u32) {
  if (found >= MOST) { return; }
  candidates[found] = Candidate(n, depth, at, feature, w);
  found++;
}

/// Of all the triangles around corner k that are not torn, the first one answers for contacts there. Walks around the corner both ways, from edge to
/// edge, through torn ones as well. The mirror of ownsCorner in src/scene/mesh.ts.
fn ownsCorner(k: u32) -> bool {
  let body = mesh[triangle * TRIANGLE_WORDS + k];
  for (var way = 0u; way <= 2u; way += 2u) {
    var from_ = triangle;
    var edge = (k + way) % 3u;
    for (var n = 0u; n < 12u; n++) {
      let next = mesh[from_ * TRIANGLE_WORDS + 4u + edge];
      if (next == NONE || next == triangle) { break; }
      let at = next * TRIANGLE_WORDS;
      if (next < triangle && (mesh[at + 3u] & MESH_TORN) == 0u) { return false; }
      let c = select(select(2u, 1u, mesh[at + 1u] == body), 0u, mesh[at] == body);
      edge = select(c, (c + 2u) % 3u, mesh[at + 4u + c] == from_);
      from_ = next;
    }
  }
  return true;
}

struct Closest { w: vec3f, edge: u32, corner: u32 }

/// Closest point of the triangle to p, and which edge or corner it lies on (Ericson, Real-Time Collision Detection, 5.1.5).
fn closest(p: vec3f) -> Closest {
  let ab = tri[1] - tri[0];
  let ac = tri[2] - tri[0];
  let ap = p - tri[0];
  let bp = p - tri[1];
  let cp = p - tri[2];
  let d1 = dot(ab, ap);
  let d2 = dot(ac, ap);
  if (d1 <= 0.0 && d2 <= 0.0) { return Closest(vec3f(1.0, 0.0, 0.0), NONE, 0u); }
  let d3 = dot(ab, bp);
  let d4 = dot(ac, bp);
  if (d3 >= 0.0 && d4 <= d3) { return Closest(vec3f(0.0, 1.0, 0.0), NONE, 1u); }
  let vc = d1 * d4 - d3 * d2;
  if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) {
    let v = d1 / (d1 - d3);
    return Closest(vec3f(1.0 - v, v, 0.0), 0u, NONE);
  }
  let d5 = dot(ab, cp);
  let d6 = dot(ac, cp);
  if (d6 >= 0.0 && d5 <= d6) { return Closest(vec3f(0.0, 0.0, 1.0), NONE, 2u); }
  let vb = d5 * d2 - d1 * d6;
  if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) {
    let w = d2 / (d2 - d6);
    return Closest(vec3f(1.0 - w, 0.0, w), 2u, NONE);
  }
  let va = d3 * d6 - d5 * d4;
  if (va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0) {
    let w = (d4 - d3) / (d4 - d3 + d5 - d6);
    return Closest(vec3f(0.0, 1.0 - w, w), 1u, NONE);
  }
  let f = 1.0 / (va + vb + vc);
  return Closest(vec3f(1.0 - (vb + vc) * f, vb * f, vc * f), NONE, NONE);
}

fn pointAt(w: vec3f) -> vec3f { return w.x * tri[0] + w.y * tri[1] + w.z * tri[2]; }

/// A point of the core of a round shape against the triangle.
fn roundPoint(p: vec3f, radius: f32, feature: u32) {
  let c = closest(p);
  if (c.edge != NONE && (edges & (1u << min(c.edge, 3u))) == 0u) { return; }
  let reach = radius + thick;
  let d = p - pointAt(c.w);
  // The way out: along the normal over the face, away from the edge beside it, and back through the sheet for what has come out on the wrong side.
  var out = side * normal;
  var gap = dot(d, out);
  if (c.edge != NONE || c.corner != NONE) {
    let l = length(d);
    if (l < 1e-9) {
      gap = 0.0;
    } else {
      let s = select(1.0, -1.0, gap < -0.5 * l && l < reach + held);
      out = d * (s / l);
      gap = s * l;
    }
  }
  if (gap - reach > margin || gap < -reach - held) { return; }
  if (c.corner != NONE && !ownsCorner(min(c.corner, 2u))) { return; }
  propose(-out, p - radius * out, c.w, reach - gap, feature);
}

struct Crossing { hit: bool, s: f32, t: f32 }

/// Closest points of the segments c +- e and p to p + d. Only if they lie within both.
fn crossing(c: vec3f, e: vec3f, p: vec3f, d: vec3f) -> Crossing {
  let r = c - p;
  let aa = dot(e, e);
  let ee = dot(d, d);
  let b = dot(e, d);
  let cc = dot(e, r);
  let f = dot(d, r);
  let denominator = aa * ee - b * b;
  if (denominator <= 1e-4 * aa * ee) { return Crossing(false, 0.0, 0.0); }
  let s = (b * f - cc * ee) / denominator;
  let t = (aa * f - b * cc) / denominator;
  return Crossing(s > -1.0 && s < 1.0 && t > 0.0 && t < 1.0, s, t);
}

fn onEdge(k: u32, t: f32) -> vec3f {
  switch k {
    case 0u: { return vec3f(1.0 - t, t, 0.0); }
    case 1u: { return vec3f(0.0, 1.0 - t, t); }
    default: { return vec3f(t, 0.0, 1.0 - t); }
  }
}

fn boxTouch(center: vec3f, r: mat3x3f, half: vec3f, closed: bool) {
  // Whatever is deeper touches the other side of the soft body, or nothing at all.
  let least = min(half.x, min(half.y, half.z)) + thick + held;
  let limit = select(least, min(least, 3.0 * thick + margin), closed);
  for (var v = 0u; v < 8u; v++) {
    let s = select(-half, half, vec3<bool>((v & 1u) != 0u, (v & 2u) != 0u, (v & 4u) != 0u));
    let p = center + r * s;
    let d = side * dot(normal, p - tri[0]);
    if (d - thick > margin || d < -limit) { continue; }
    let c = closest(p - side * d * normal);
    if (c.edge != NONE || c.corner != NONE) { continue; }
    propose(-side * normal, p, c.w, thick - d, 1u + v);
  }
  for (var k = 0u; k < 3u; k++) {
    // The corner against the nearest point of the box or, from inside, the nearest face.
    let local = transpose(r) * (tri[k] - center);
    var beyond = local - clamp(local, -half, half);
    var gap = length(beyond);
    if (gap - thick > margin) { continue; }
    if (gap < 1e-9) {
      let depth = half - abs(local);
      let face = select(select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), depth.y <= depth.z), vec3f(1.0, 0.0, 0.0), depth.x <= min(depth.y, depth.z));
      beyond = select(face, -face, local < vec3f(0.0));
      gap = -dot(depth, face);
    } else {
      let across = abs(transpose(r) * drift);
      var under = NONE;
      var narrowest = 0.5 * length(drift);
      for (var i = 0u; i < 3u; i++) {
        if (across[i] < narrowest && abs(abs(beyond[i]) - thick) < GRAZE * thick) {
          under = i;
          narrowest = across[i];
        }
      }
      if (under == NONE) {
        beyond /= gap;
      } else {
        var face = vec3f(0.0);
        face[under] = sign(beyond[under]);
        gap = abs(beyond[under]);
        beyond = face;
      }
    }
    if (!ownsCorner(k)) { continue; }
    let m = r * beyond;
    propose(m, tri[k] - gap * m, vec3f(f32(k == 0u), f32(k == 1u), f32(k == 2u)), thick - gap, 9u + k);
  }
  // Between two edges the way out is no longer than along the normal or a face of the box, or they are not what touches.
  let a = transpose(r) * (tri[0] - center);
  let b = transpose(r) * (tri[1] - center);
  let c_ = transpose(r) * (tri[2] - center);
  let faces = thick + half - max(min(a, min(b, c_)), -max(a, max(b, c_)));
  let through = thick - side * dot(normal, center - tri[0]) + dot(abs(transpose(r) * normal), half);
  let deep = max(min(through, min(faces.x, min(faces.y, faces.z))), 0.0) + 1e-3;
  for (var k = 0u; k < 3u; k++) {
    if ((edges & (1u << k)) == 0u) { continue; }
    let p = tri[k];
    let d = tri[(k + 1u) % 3u] - p;
    for (var axis = 0u; axis < 3u; axis++) {
      let e = r[axis] * half[axis];
      var m = cross(e, d);
      let l = length(m);
      if (l <= 1e-2 * half[axis] * length(d)) { continue; }
      m /= l;
      if (dot(m, p - center) < 0.0) { m = -m; }
      // Of the four edges along this axis the one that reaches farthest towards the triangle.
      let u = (axis + 1u) % 3u;
      let w = (axis + 2u) % 3u;
      let su = select(half[u], -half[u], dot(r[u], m) < 0.0);
      let sw = select(half[w], -half[w], dot(r[w], m) < 0.0);
      let c = center + r[u] * su + r[w] * sw;
      let x = crossing(c, e, p, d);
      if (!x.hit) { continue; }
      let at = c + x.s * e;
      let gap = dot(m, p + x.t * d - at);
      if (gap - thick > margin || gap < -limit || thick - gap > deep) { continue; }
      propose(m, at, onEdge(k, x.t), thick - gap, 16u + 16u * k + 4u * axis + select(0u, 1u, su < 0.0) + select(0u, 2u, sw < 0.0));
    }
  }
}

fn capsuleTouch(center: vec3f, e: vec3f, radius: f32) {
  roundPoint(center - e, radius, 1u);
  roundPoint(center + e, radius, 2u);
  for (var k = 0u; k < 3u; k++) {
    if ((edges & (1u << k)) == 0u) { continue; }
    let d = tri[(k + 1u) % 3u] - tri[k];
    let x = crossing(center, e, tri[k], d);
    if (!x.hit) { continue; }
    let p = center + x.s * e;
    let way = tri[k] + x.t * d - p;
    let l = length(way);
    var m = -side * normal;
    var gap = l;
    if (l >= 1e-9) {
      // The axis may have gone through the sheet.
      let s = select(1.0, -1.0, side * dot(way, normal) > 0.5 * l && l < radius + thick + held);
      m = way * (s / l);
      gap = s * l;
    }
    if (gap - radius - thick > margin) { continue; }
    propose(m, p + radius * m, onEdge(k, x.t), radius + thick - gap, 4u + k);
  }
}

fn word(at: u32) -> f32 { return bitcast<f32>(mesh[at]); }

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&counters[CNT_PAIRS_MESH])) { return; }
  let collider = mesh[params.meshPairs + 2u * id.x];
  let t = mesh[params.meshPairs + 2u * id.x + 1u];
  let at = t * TRIANGLE_WORDS;
  let v = vec3u(mesh[at], mesh[at + 1u], mesh[at + 2u]);
  let flags = mesh[at + 3u];
  let body = colliders[collider].body;
  let pose = poses[body];
  for (var k = 0u; k < 3u; k++) { tri[k] = poses[v[k]].p.xyz - pose.p.xyz; }
  normal = cross(tri[1] - tri[0], tri[2] - tri[0]);
  let area = length(normal);
  if (area <= 1e-12) { return; }
  normal /= area;
  thick = word(at + 18u);
  margin = pose.p.w + max(poses[v.x].p.w, max(poses[v.y].p.w, poses[v.z].p.w));
  let family = mesh[at + 7u];
  let shape = colliders[collider].shape;
  let size = colliders[collider].lp.w;
  let own = family != 0u && family == colliders[collider].family;
  if (own) {
    let step = bodies[body].yp.xyz;
    var towards = 0.0;
    for (var k = 0u; k < 3u; k++) { towards = max(towards, distance(step, bodies[v[k]].yp.xyz)); }
    let rest = array<vec2f, 3>(vec2f(word(at + 12u), word(at + 13u)), vec2f(word(at + 14u), word(at + 15u)), vec2f(word(at + 16u), word(at + 17u)));
    let gap = ownGap(thick + size, min(distance(rest[0], rest[1]), min(distance(rest[1], rest[2]), distance(rest[2], rest[0]))));
    margin = selfMargin(margin, gap, towards);
    thick = gap - size;
  }
  triangle = t;
  edges = 0u;
  for (var k = 0u; k < 3u; k++) {
    let twin = mesh[at + 4u + k];
    if (twin == NONE || twin > t || (mesh[min(twin, params.triangleCount) * TRIANGLE_WORDS + 3u] & MESH_TORN) != 0u) { edges |= 1u << k; }
  }

  let center = qrot(pose.q, colliders[collider].lp.xyz);
  let old = findPrevious(collider, TRIANGLE_BIT | t);
  held = select(0.0, margin, old != NONE);
  // Closed surfaces keep everything outside. Others keep it where it was, and at first where its centre is.
  let closed = (flags & MESH_CLOSED) != 0u;
  side = 1.0;
  if (!closed) {
    var where_ = dot(center - tri[0], normal);
    if (old != NONE) {
      let before = -dot(previous[old].n, normal);
      if (abs(before) > 0.2) { where_ = before; }
    }
    side = select(1.0, -1.0, where_ < 0.0);
  }

  // While the two are apart, the nearest points now say little about where they will meet: a cloth that is pulled away under a plate would run into its
  // rim from behind. So the normal and the points are those of the moment at which the gap closes, and the depth is that of now along this normal.
  let turned = qmat(qmul(pose.q, colliders[collider].lq));
  drift = (bodies[v.x].yp.xyz + bodies[v.y].yp.xyz + bodies[v.z].yp.xyz) / 3.0 - bodies[body].yp.xyz;
  let now = tri;
  var share = 0.0;
  for (var n = 0u; ; n++) {
    found = 0u;
    if (shape == SHAPE_BOX) {
      boxTouch(center, turned, colliders[collider].half.xyz, closed);
    } else if (shape == SHAPE_CAPSULE) {
      capsuleTouch(center, turned[1] * colliders[collider].half.y, size);
    } else if (shape == SHAPE_SPHERE) {
      roundPoint(center, size, 1u);
    } else {
      convexTouch(collider, center, turned, size, closed);
    }
    if (found == 0u) { return; }
    leading = 0u;
    for (var i = 1u; i < found; i++) { if (candidates[i].depth > candidates[leading].depth + 1e-5) { leading = i; } }
    let first = candidates[leading];
    let along = dot(first.n, drift);
    if (n == ADVANCES || first.depth > -1e-3 || share == HORIZON || along >= 0.0) { break; }
    share = min(HORIZON, share + first.depth / min(along, -1e-9));
    for (var k = 0u; k < 3u; k++) { tri[k] = now[k] + share * drift; }
  }
  tri = now;
  for (var i = 0u; i < found; i++) { candidates[i].depth += share * dot(candidates[leading].n, drift); }
  emit(collider, t, body, v, old, at, own);
}

/// Contacts of a manifold share one normal. Candidates whose own differs by more than this cosine from that of the deepest are left out.
const AGREE: f32 = 0.94;

/// `own`: the collider is a vertex of the same cloth, as light and as easily moved as the triangle.
fn emit(collider: u32, t: u32, body: u32, v: vec3u, old: u32, at: u32, own: bool) {
  let n = candidates[leading].n;
  var chosen = array<u32, 4>(leading, 0u, 0u, 0u);
  var count = 1u;
  for (var i = 0u; i < found && count < 4u; i++) {
    if (i == leading || dot(candidates[i].n, n) < AGREE) { continue; }
    chosen[count] = i;
    count++;
  }
  let first = candidates[leading].w;
  let inverse = inverseMass(body) + dot(first * first, vec3f(inverseMass(v.x), inverseMass(v.y), inverseMass(v.z)));
  if (inverse == 0.0) { return; }
  let slot = atomicAdd(&counters[CNT_MANIFOLDS], 1u);
  if (slot >= params.manifoldCapacity) {
    atomicAdd(&counters[CNT_MANIFOLDS_DROPPED], 1u);
    return;
  }
  atomicAdd(&counters[CNT_CONTACTS], count);
  manifolds[slot].bodyA = body;
  manifolds[slot].bodyB = v.x;
  manifolds[slot].colliderA = collider;
  manifolds[slot].colliderB = TRIANGLE_BIT | t;
  manifolds[slot].n = n;
  manifolds[slot].count = count;
  manifolds[slot].friction = sqrt(colliders[collider].friction * word(at + 11u)) * params.frictionScale;
  manifolds[slot].massScale = params.invDt * params.invDt / inverse + select(word(at + 19u), 0.0, own);

  let basis = basisOf(n);
  var oldCount = 0u;
  var oldBasis = basis;
  var turn = vec3f(0.0);
  if (old != NONE) {
    oldCount = min(previous[old].count, 4u);
    oldBasis = basisOf(previous[old].n);
    turn = turnSince(bodies[body].x0q, poses[body].q);
  }
  // An old contact goes on in the one with its feature, or else in the nearest, within a fair part of the triangle.
  var source = array<u32, 4>(NONE, NONE, NONE, NONE);
  var claimed = 0u;
  for (var i = 0u; i < count; i++) {
    for (var j = 0u; j < oldCount; j++) {
      if ((claimed & (1u << j)) == 0u && (previous[old].c[j].feature & FEATURE_MASK) == candidates[chosen[i]].feature) {
        source[i] = j;
        claimed |= 1u << j;
        break;
      }
    }
  }
  let edge = tri[1] - tri[0];
  let nearby = 0.25 * dot(edge, edge);
  for (var i = 0u; i < count; i++) {
    if (source[i] != NONE) { continue; }
    var best = nearby;
    for (var j = 0u; j < oldCount; j++) {
      if ((claimed & (1u << j)) != 0u) { continue; }
      let apart = pointAt(candidates[chosen[i]].w - previous[old].c[j].rB);
      if (dot(apart, apart) < best) {
        best = dot(apart, apart);
        source[i] = j;
      }
    }
    if (source[i] != NONE) { claimed |= 1u << source[i]; }
  }

  let drift = STICK_TOLERANCE * max(colliders[collider].half.w, thick);
  for (var i = 0u; i < count; i++) {
    let c = candidates[chosen[i]];
    var arm = c.at;
    var lambda = vec3f(0.0);
    var k = vec3f(0.0);
    var slip = vec2f(0.0);
    var stick = CONTACT_STICK;
    if (source[i] != NONE) {
      let was = previous[old].c[source[i]];
      let force = was.lambdaN * oldBasis.n + was.lambdaT * oldBasis.t + was.lambdaB * oldBasis.b;
      lambda = vec3f(max(dot(force, n), 0.0), dot(force, basis.t), dot(force, basis.b));
      k = vec3f(was.kN, was.kT, was.kT);
      if (was.lambdaN > 0.0) { stick = was.feature & CONTACT_STICK; }
      if (was.lambdaN > 0.0 && stick != 0u) {
        // How far static friction has let the two anchors be pulled apart. The arm on A takes it over, as the weights cannot. Linear in the turn,
        // see contact-emit.wgsl.
        let apart = was.rA + cross(turn, was.rA) - pointAt(was.rB);
        slip = vec2f(dot(apart, basis.t), dot(apart, basis.b));
        if (dot(slip, slip) <= drift * drift) {
          arm += slip.x * basis.t + slip.y * basis.b;
        } else {
          slip = vec2f(0.0);
          stick = 0u;
        }
      }
    }
    manifolds[slot].c[i] = Contact(arm, lambda.x, c.w, lambda.y, vec3f(c.depth - params.contactSlop, slip), lambda.z, k.x, k.y, k.z, c.feature | stick);
  }
}
