#import "contact-emit"
// Box against box: separating-axis test over 15 axes, then either a clipped face manifold or one edge-edge contact.

@group(0) @binding(8) var<storage, read> pairs: array<vec2u>;

// Axis codes: 0..2 faces of A, 3..5 faces of B, 6 + 3 i + j edge i of A against edge j of B.
struct Axis { code: u32, separation: f32 }

/// Edges closer to parallel than this (sin^2) are skipped: a face axis separates such boxes just as well, and the crossing
/// point would be badly conditioned.
const PARALLEL: f32 = 2.5e-5;

/// Overlap polygon in the reference face's plane: x, y across the face, z = height above it. Four clipped edges give at most
/// eight points, plus the four corners of the reference face.
var<private> polygon: array<vec3f, 12>;
var<private> polygonId: array<u32, 12>;

fn argMax(v: vec3f) -> u32 {
  return select(select(2u, 1u, v.y >= v.z), 0u, v.x >= v.y && v.x >= v.z);
}

/// Bonus for whichever of the three axes starting at code `first` was used last step.
fn favour(first: u32, code: u32, bonus: f32) -> vec3f {
  return select(vec3f(0.0), vec3f(bonus), vec3u(first, first + 1u, first + 2u) == vec3u(code));
}

/// The axis of largest separation (least penetration). Columns of `edges` are the edges of B, rows those of A.
fn largest(a: vec3f, b: vec3f, edges: mat3x3f) -> Axis {
  var code = argMax(a);
  var best = Axis(code, a[code]);
  code = argMax(b);
  if (b[code] > best.separation) { best = Axis(3u + code, b[code]); }
  for (var j = 0u; j < 3u; j++) {
    let column = edges[j];
    code = argMax(column);
    if (column[code] > best.separation) { best = Axis(6u + 3u * code + j, column[code]); }
  }
  return best;
}

/// Unit vector along a separating axis, from A to B. `d` leads from the centre of A to that of B.
fn axisOf(code: u32, d: vec3f, axesA: mat3x3f, axesB: mat3x3f) -> vec3f {
  var n: vec3f;
  if (code < 3u) {
    n = axesA[code];
  } else if (code < 6u) {
    n = axesB[code - 3u];
  } else {
    n = normalize(cross(axesA[(code - 6u) / 3u], axesB[(code - 6u) % 3u]));
  }
  return select(-n, n, dot(n, d) >= 0.0);
}

/// One box seen from the frame of another.
struct View {
  centre: vec3f,           // of the incident box
  axes: mat3x3f,           // its axes
  half: vec3f,             // its half extents
  reference: vec3f,        // half extents of the box whose frame this is
}

/// Clips the incident box's most opposed face against the side planes of reference face k. Fills `polygon`, returns its size.
fn clipFaces(view: View, k: u32, side: f32, margin: f32, base: ptr<function, u32>) -> u32 {
  let u = (k + 1u) % 3u;
  let v = (k + 2u) % 3u;
  let facing = side * vec3f(view.axes[0][k], view.axes[1][k], view.axes[2][k]);
  let j = argMax(abs(facing));
  let flip = select(1.0, -1.0, facing[j] > 0.0);
  *base = (j << 5u) | (select(0u, 1u, flip > 0.0) << 7u) | (select(0u, 1u, side > 0.0) << 8u);
  let j1 = (j + 1u) % 3u;
  let j2 = (j + 2u) % 3u;
  let centre = view.centre + flip * view.half[j] * view.axes[j];
  let edge1 = view.half[j1] * view.axes[j1];
  let edge2 = view.half[j2] * view.axes[j2];
  let f = vec3f(centre[u], centre[v], side * centre[k] - view.reference[k]);
  let e1 = vec3f(edge1[u], edge1[v], side * edge1[k]);
  let e2 = vec3f(edge2[u], edge2[v], side * edge2[k]);

  // The rectangle is a hair too large for incident corners and, below, a hair too small for its own, so that boxes stacked
  // flush keep reporting the same corners instead of flipping between two coincident sets.
  let rect = vec2f(view.reference[u], view.reference[v]);
  let bound = rect * 1.0002;
  var count = 0u;
  var start = f + e1 + e2;
  for (var i = 0u; i < 4u; i++) {
    // Corners in turn: (+,+), (-,+), (-,-), (+,-).
    let step = select(e1, e2, (i & 1u) == 1u) * select(-2.0, 2.0, i >= 2u);
    let origin = start;
    start += step;
    // Liang-Barsky: the part of the edge inside each slab. A step of zero becomes a tiny one, sending its bounds to infinity.
    let d = select(step.xy, vec2f(1e-12), abs(step.xy) < vec2f(1e-12));
    let ta = (-bound - origin.xy) / d;
    let tb = (bound - origin.xy) / d;
    let enter = min(ta, tb);
    let leave = max(ta, tb);
    let t0 = max(0.0, max(enter.x, enter.y));
    let t1 = min(1.0, min(leave.x, leave.y));
    if (t0 > t1) { continue; }
    let first = origin + t0 * step;
    if (first.z <= margin) {
      // Feature: incident corner i, or edge i crossing one of the four side planes.
      let axis = select(0u, 1u, enter.y > enter.x);
      polygon[count] = first;
      polygonId[count] = select(4u + 4u * i + 2u * axis + select(0u, 1u, d[axis] > 0.0), i, t0 == 0.0);
      count++;
    }
    if (t1 < 1.0 && t1 > t0) {
      let last = origin + t1 * step;
      if (last.z <= margin) {
        let axis = select(0u, 1u, leave.y < leave.x);
        polygon[count] = last;
        polygonId[count] = 4u + 4u * i + 2u * axis + select(1u, 0u, d[axis] > 0.0);
        count++;
      }
    }
  }
  // Corners of the reference face that lie over the incident face. The determinant is at least the face area / sqrt(3),
  // because the incident face is the most opposed one.
  let inverse = 1.0 / (e1.x * e2.y - e1.y * e2.x);
  for (var i = 0u; i < 4u; i++) {
    let corner = select(-rect, rect, vec2<bool>((i & 1u) != 0u, (i & 2u) != 0u));
    let r = corner - f.xy;
    let a = (r.x * e2.y - r.y * e2.x) * inverse;
    let b = (e1.x * r.y - e1.y * r.x) * inverse;
    if (max(abs(a), abs(b)) >= 0.9998) { continue; }
    let height = f.z + a * e1.z + b * e2.z;
    if (height > margin) { continue; }
    polygon[count] = vec3f(corner, height);
    polygonId[count] = 20u + i;
    count++;
  }
  return count;
}

fn cross2(a: vec2f, b: vec2f) -> f32 { return a.x * b.y - a.y * b.x; }

/// At most four of the polygon's points: the deepest, the one furthest from it, then the two that add most area. Points used
/// last step get a head start, or equally deep resting contacts would trade places every step and lose their history.
fn reduce(count: u32, old: vec4u, base: u32, tolerance: f32) -> vec4u {
  if (count <= 4u) { return vec4u(0u, 1u, 2u, 3u); }
  var known = 0u;
  for (var i = 0u; i < count; i++) {
    known |= select(0u, 1u << i, any(old == vec4u(base | polygonId[i])));
  }
  var pick = vec4u(0u);
  var best = -1e30;
  for (var i = 0u; i < count; i++) {
    let score = select(0.0, tolerance, extractBits(known, i, 1u) == 1u) - polygon[i].z;
    if (score > best) { best = score; pick.x = i; }
  }
  let p = polygon[pick.x].xy;
  best = -1.0;
  for (var i = 0u; i < count; i++) {
    let r = polygon[i].xy - p;
    let score = dot(r, r) * select(1.0, 1.2, extractBits(known, i, 1u) == 1u);
    if (i != pick.x && score > best) { best = score; pick.y = i; }
  }
  let q = polygon[pick.y].xy;
  best = -1.0;
  for (var i = 0u; i < count; i++) {
    let score = abs(cross2(q - p, polygon[i].xy - p)) * select(1.0, 1.1, extractBits(known, i, 1u) == 1u);
    if (i != pick.x && i != pick.y && score > best) { best = score; pick.z = i; }
  }
  let r = polygon[pick.z].xy;
  let turn = select(-1.0, 1.0, cross2(q - p, r - p) >= 0.0);
  best = -1e30;
  for (var i = 0u; i < count; i++) {
    if (i == pick.x || i == pick.y || i == pick.z) { continue; }
    // Area gained outside the triangle, over whichever side the point lies.
    let c = polygon[i].xy;
    let gain = -min(turn * cross2(q - p, c - p), min(turn * cross2(r - q, c - q), turn * cross2(p - r, c - r)));
    let score = gain * select(1.0, 1.1, extractBits(known, i, 1u) == 1u);
    if (score > best) { best = score; pick.w = i; }
  }
  return pick;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= min(atomicLoad(&counters[CNT_PAIRS_BOX]), params.pairCapacity)) { return; }
  let a = min(pairs[id.x].x, pairs[id.x].y);
  let b = max(pairs[id.x].x, pairs[id.x].y);
  if (colliders[a].shape != SHAPE_BOX || colliders[b].shape != SHAPE_BOX) { return; }

  let bodyA = colliders[a].body;
  let bodyB = colliders[b].body;
  let boundA = colliders[a].half.w;
  let boundB = colliders[b].half.w;
  var pair = makePair(a, b, bodyA, bodyB, colliders[a].friction, colliders[b].friction, min(boundA, boundB));
  let reach = boundA + boundB + pair.margin;
  let hA = colliders[a].half.xyz;
  let hB = colliders[b].half.xyz;
  let thinnest = min(min(hA.x, min(hA.y, hA.z)), min(hB.x, min(hB.y, hB.z)));
  let hair = vec3f(1e-4 * thinnest);      // enough to break ties between a face and an edge axis that coincides with it

  var centreA: vec3f;
  var centreB: vec3f;
  var axesA: mat3x3f;
  var axesB: mat3x3f;
  var r: mat3x3f;          // B seen from A: axes and centre
  var tA: vec3f;
  var tB: vec3f;
  var faceA: vec3f;
  var faceB: vec3f;
  var edges: mat3x3f;
  var least: Axis;
  for (var look = 0u; look <= MEETING_PASSES; look++) {
    let qA = turnedAt(bodyA, pair.when);
    let qB = turnedAt(bodyB, pair.when);
    centreA = qrot(qA, colliders[a].lp.xyz);
    centreB = pair.toB + qrot(qB, colliders[b].lp.xyz);
    let d = centreB - centreA;
    if (dot(d, d) > reach * reach) { return; }

    axesA = qmat(qmul(qA, colliders[a].lq));
    axesB = qmat(qmul(qB, colliders[b].lq));
    r = transpose(axesA) * axesB;
    let absR = mat3x3f(abs(r[0]), abs(r[1]), abs(r[2]));
    tA = d * axesA;
    faceA = abs(tA) - (hA + absR * hB);
    if (max(faceA.x, max(faceA.y, faceA.z)) > pair.margin) { return; }
    tB = d * axesB;
    faceB = abs(tB) - (hB + hA * absR);
    if (max(faceB.x, max(faceB.y, faceB.z)) > pair.margin) { return; }

    // Edge axes a_i x b_j, three values of i at a time. With c = b_j in A's frame, e_i x c has the components (0, -c_z, c_y) and
    // its cyclic shifts.
    for (var j = 0u; j < 3u; j++) {
      let c = r[j];
      let ac = absR[j];
      let j1 = (j + 1u) % 3u;
      let j2 = (j + 2u) % 3u;
      let extent = hA.yzx * ac.zxy + hA.zxy * ac.yzx + hB[j1] * absR[j2] + hB[j2] * absR[j1];
      let length2 = c.yzx * c.yzx + c.zxy * c.zxy;
      let separation = (abs(cross(c, tA)) - extent) * inverseSqrt(max(length2, vec3f(PARALLEL)));
      let usable = select(vec3f(-1e30), separation, length2 > vec3f(PARALLEL));
      if (max(usable.x, max(usable.y, usable.z)) > pair.margin) { return; }
      edges[j] = usable;
    }
    least = largest(faceA, faceB, edges - mat3x3f(hair, hair, hair));
    if (look == MEETING_PASSES || !moveOn(&pair, least.separation, axisOf(least.code, d, axesA, axesB))) { break; }
  }

  let old = findPrevious(a, b);
  var oldFeatures = vec4u(NONE);
  if (old != NONE) {
    for (var i = 0u; i < previous[old].count; i++) { oldFeatures[i] = previous[old].c[i].feature & FEATURE_MASK; }
  }
  let oldAxis = select(oldFeatures.x >> 9u, NONE, old == NONE);

  // Axes that are nearly as good as the best one are interchangeable, but switching between them moves every contact point.
  // Prefer faces to edges, A to B, and last step's choice to all others.
  let tolerance = 0.01 * min(thinnest, 0.2) + 0.1 * params.contactSlop; // at most about 2 mm
  var chosen = largest(
    faceA + favour(0u, oldAxis, tolerance),
    faceB - 0.5 * tolerance + favour(3u, oldAxis, tolerance),
    mat3x3f(
      edges[0] - tolerance + select(vec3f(0.0), vec3f(tolerance), vec3u(6u, 9u, 12u) == vec3u(oldAxis)),
      edges[1] - tolerance + select(vec3f(0.0), vec3f(tolerance), vec3u(7u, 10u, 13u) == vec3u(oldAxis)),
      edges[2] - tolerance + select(vec3f(0.0), vec3f(tolerance), vec3u(8u, 11u, 14u) == vec3u(oldAxis))));

  // Last step's edge pair can still win here after its edges have slid past each other. Then the exact choice takes over.
  for (var attempt = 0u; attempt < 2u; attempt++) {
    var normal: vec3f;
    var count = 0u;
    if (chosen.code < 6u) {
      let onA = chosen.code < 3u;
      let k = select(chosen.code - 3u, chosen.code, onA);
      var view = View(tA, r, hB, hA);
      var frame = axesA;
      if (!onA) {
        view = View(-tB, transpose(r), hA, hB);
        frame = axesB;
      }
      let side = select(-1.0, 1.0, view.centre[k] >= 0.0);
      var base = 0u;
      let size = clipFaces(view, k, side, pair.margin, &base);
      base |= chosen.code << 9u;
      let pick = reduce(size, oldFeatures, base, tolerance);
      count = min(size, 4u);
      // Midpoint between the point on the incident face and its projection onto the reference face.
      let origin = select(centreB, centreA, onA);
      for (var i = 0u; i < count; i++) {
        let p = polygon[pick[i]];
        var local: vec3f;
        local[k] = side * (view.reference[k] + 0.5 * p.z);
        local[(k + 1u) % 3u] = p.x;
        local[(k + 2u) % 3u] = p.y;
        points[i] = vec4f(origin + frame * local, -p.z);
        features[i] = base | polygonId[pick[i]];
      }
      normal = select(-side, side, onA) * frame[k];
    } else {
      let i = (chosen.code - 6u) / 3u;
      let j = (chosen.code - 6u) % 3u;
      var axis = vec3f(0.0);
      axis[i] = 1.0;
      let c = r[j];
      var n = normalize(cross(axis, c));
      n = select(-n, n, dot(n, tA) >= 0.0);
      // Middle of the edge of A furthest along n, and of the edge of B furthest against it, in A's frame.
      let onB = n * r;
      var signsA = select(vec3f(-1.0), vec3f(1.0), n >= vec3f(0.0));
      var signsB = select(vec3f(-1.0), vec3f(1.0), onB < vec3f(0.0));
      signsA[i] = 0.0;
      signsB[j] = 0.0;
      let middleA = signsA * hA;
      let middleB = tA + r * (signsB * hB);
      // Closest points of the two lines.
      let w = middleA - middleB;
      let cosine = c[i];
      let wB = dot(w, c);
      let inverse = 1.0 / max(1.0 - cosine * cosine, PARALLEL);
      let x = (cosine * wB - w[i]) * inverse;
      let y = (wB - cosine * w[i]) * inverse;
      let slack = 1e-3 * (hA[i] + hB[j]);
      if (abs(x) <= hA[i] + slack && abs(y) <= hB[j] + slack) {
        let onEdgeA = middleA + x * axis;
        let onEdgeB = middleB + y * c;
        points[0] = vec4f(centreA + axesA * (0.5 * (onEdgeA + onEdgeB)), dot(onEdgeA - onEdgeB, n));
        let corners = vec4<bool>(signsA[(i + 1u) % 3u] > 0.0, signsA[(i + 2u) % 3u] > 0.0, signsB[(j + 1u) % 3u] > 0.0, signsB[(j + 2u) % 3u] > 0.0);
        features[0] = (chosen.code << 9u) | dot(select(vec4u(0u), vec4u(1u, 2u, 4u, 8u), corners), vec4u(1u));
        count = 1u;
      }
      normal = axesA * n;
    }
    if (count > 0u) {
      emitManifold(pair, normal, count, old);
      return;
    }
    if (chosen.code == least.code) { return; }
    chosen = least;
  }
}
