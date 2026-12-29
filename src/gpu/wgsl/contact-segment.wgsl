#import "contact-emit"
// Contacts between rounded segments and between a rounded segment and a box. A capsule is a segment with a radius, a sphere the
// same with no length, so two routines cover every pair that is not box against box.

struct Segment {
  centre: vec3f,
  half: vec3f,             // from the centre to one end; zero for a sphere
  radius: f32,
}

/// Normal from the first shape to the second, and how many entries of `points` and `features` were filled.
struct Touch { normal: vec3f, count: u32 }

fn addPoint(count: ptr<function, u32>, middle: vec3f, depth: f32, feature: u32, margin: f32) {
  if (depth < -margin) { return; }
  points[*count] = vec4f(middle, depth);
  features[*count] = feature;
  (*count)++;
}

/// Closest point of a segment to p, as a parameter in [-1, 1].
fn closestOn(s: Segment, p: vec3f) -> f32 {
  return clamp(dot(p - s.centre, s.half) / max(dot(s.half, s.half), 1e-20), -1.0, 1.0);
}

fn touchSegments(a: Segment, b: Segment, margin: f32) -> Touch {
  let aa = dot(a.half, a.half);
  let bb = dot(b.half, b.half);
  let ab = dot(a.half, b.half);
  let gap = a.centre - b.centre;
  let crossed = cross(a.half, b.half);
  let area = dot(crossed, crossed);     // |a|^2 |b|^2 sin^2
  // Closest points of the infinite lines, then alternate clamping. Two projections are exact for segments.
  var s = 0.0;
  if (area > 1e-6 * aa * bb) { s = clamp((ab * dot(b.half, gap) - bb * dot(a.half, gap)) / area, -1.0, 1.0); }
  let t = closestOn(b, a.centre + s * a.half);
  s = closestOn(a, b.centre + t * b.half);
  let onA = a.centre + s * a.half;
  let onB = b.centre + t * b.half;
  let between = onB - onA;
  let distance = length(between);
  let radii = a.radius + b.radius;
  let depth = radii - distance;
  var n = between / max(distance, 1e-20);
  if (distance < 1e-5 * radii) {
    // The axes meet. Leave across both of them, on the side of B's centre.
    let apart = select(vec3f(0.0, 1.0, 0.0), -gap, dot(gap, gap) > 1e-10 * radii * radii);
    n = normalize(apart);
    if (area > 1e-6 * aa * bb) {
      n = normalize(crossed);
      n = select(-n, n, dot(n, apart) >= 0.0);
    } else if (max(aa, bb) > 0.0) {
      let along = normalize(select(b.half, a.half, aa >= bb));
      let across = apart - dot(apart, along) * along;
      n = tangentOf(along);
      if (dot(across, across) > 1e-6 * dot(apart, apart)) { n = normalize(across); }
    }
  }
  var count = 0u;
  if (depth < -margin) { return Touch(n, 0u); }

  // Within about 6 degrees of parallel, one point cannot hold the pair steady: use both ends of the stretch where they overlap.
  if (area < 0.01 * aa * bb) {
    let reach = ab / aa;
    let middle = dot(b.centre - a.centre, a.half) / aa;
    let lo = max(-1.0, middle - abs(reach));
    let hi = min(1.0, middle + abs(reach));
    if ((hi - lo) * sqrt(aa) > 0.1 * min(a.radius, b.radius)) {
      // Feature: which segment ends there, and which of its ends it is.
      let ends = vec2f(lo, hi);
      let endOfB = vec2u(select(3u, 4u, reach < 0.0), select(4u, 3u, reach < 0.0));
      let owner = select(vec2u(1u, 2u), endOfB, abs(ends) < vec2f(1.0));
      var best = -1e30;
      for (var i = 0u; i < 2u; i++) {
        let pA = a.centre + ends[i] * a.half;
        let pB = b.centre + closestOn(b, pA) * b.half;
        let endDepth = radii - length(pB - pA);
        best = max(best, endDepth);
        addPoint(&count, 0.5 * (pA + pB + (a.radius - b.radius) * n), endDepth, owner[i], margin);
      }
      // Slightly crossed segments are closest somewhere in between.
      if (depth <= best + 0.02 * min(a.radius, b.radius)) { return Touch(n, count); }
    }
  }
  addPoint(&count, 0.5 * (onA + onB + (a.radius - b.radius) * n), depth, 0u, margin);
  return Touch(n, count);
}

/// Part of the segment over face k: the parameters between which the other two coordinates stay inside the box. lo > hi if none.
fn overFace(s: Segment, half: vec3f, k: u32) -> vec2f {
  var range = vec2f(-1.0, 1.0);
  for (var i = 1u; i < 3u; i++) {
    let u = (k + i) % 3u;
    let d = select(s.half[u], 1e-12, abs(s.half[u]) < 1e-12);
    let ta = (-half[u] - s.centre[u]) / d;
    let tb = (half[u] - s.centre[u]) / d;
    range = vec2f(max(range.x, min(ta, tb)), min(range.y, max(ta, tb)));
  }
  return range;
}

/// Both ends of the stretch lying over face k. Works above the face and inside the box alike, because the height is signed.
fn touchFace(s: Segment, half: vec3f, k: u32, side: f32, range: vec2f, margin: f32) -> Touch {
  var n = vec3f(0.0);
  n[k] = side;
  var count = 0u;
  for (var i = 0u; i < 2u; i++) {
    let p = s.centre + range[i] * s.half;
    let height = side * p[k] - half[k];
    // Midway between the box surface and the lowest point of the round.
    addPoint(&count, p - n * (0.5 * (height + s.radius)), s.radius - height, 1u + i, margin);
    if (s.half.x == 0.0 && s.half.y == 0.0 && s.half.z == 0.0) { break; }
  }
  return Touch(n, count);
}

/// In the box's frame. The normal points from the box to the segment.
fn touchBox(s: Segment, half: vec3f, margin: f32) -> Touch {
  // Squared distance to a box is convex and piecewise quadratic along the segment, with breaks where a coordinate enters or
  // leaves its slab. Bracket the zero of its derivative between breaks; inside the bracket the derivative is linear.
  var lo = -1.0;
  var hi = 1.0;
  var slopeLo = outsideSlope(s, half, lo);
  var slopeHi = outsideSlope(s, half, hi);
  var t = 0.0;
  if (slopeLo >= 0.0) { t = lo; hi = lo; }
  if (slopeHi <= 0.0) { t = hi; lo = hi; }
  if (lo < hi) {
    for (var i = 0u; i < 6u; i++) {
      let k = i % 3u;
      if (s.half[k] == 0.0) { continue; }
      let at = (select(-half[k], half[k], i >= 3u) - s.centre[k]) / s.half[k];
      if (at <= lo || at >= hi) { continue; }
      let slope = outsideSlope(s, half, at);
      if (slope < 0.0) { lo = at; slopeLo = slope; } else { hi = at; slopeHi = slope; }
    }
    t = lo - slopeLo * (hi - lo) / max(slopeHi - slopeLo, 1e-30);
  }
  let p = s.centre + clamp(t, -1.0, 1.0) * s.half;
  let q = clamp(p, -half, half);
  let distance = length(p - q);
  let length2 = dot(s.half, s.half);

  if (distance > 1e-3 * s.radius) {
    let depth = s.radius - distance;
    let n = (p - q) / distance;
    if (depth < -margin) { return Touch(n, 0u); }
    // Over a face: a contact at both ends, so that it rests without rocking, and one that lands on its tip does not swing the other through.
    let k = largestOf(abs(n));
    let above = dot(vec3f(p != q), vec3f(1.0)) == 1.0;    // straight above, not beside an edge that would clip the nearest point away
    if (above || (abs(n[k]) > 0.98 && s.half[k] * s.half[k] < 0.01 * length2)) {
      let range = overFace(s, half, k);
      if ((range.y - range.x) * sqrt(length2) > 0.1 * s.radius) { return touchFace(s, half, k, sign(n[k]), range, margin); }
    }
    var count = 0u;
    addPoint(&count, 0.5 * (q + p - s.radius * n), depth, 0u, margin);
    return Touch(n, count);
  }

  // The segment itself touches or enters the box, so the closest points say nothing. Leave along the axis of least penetration.
  let faces = abs(s.centre) - half - abs(s.half);
  let k = largestOf(faces);
  let side = select(-1.0, 1.0, s.centre[k] >= 0.0);
  var best = faces[k] + 0.01 * min(s.radius, min(half.x, min(half.y, half.z)));
  var edge = 3u;
  var across = vec3f(0.0);
  for (var i = 0u; i < 3u; i++) {
    var axis = vec3f(0.0);
    axis[i] = 1.0;
    let l = cross(axis, s.half);
    let size2 = dot(l, l);
    if (size2 <= 1e-4 * length2) { continue; }
    let n = l * inverseSqrt(size2) * select(-1.0, 1.0, dot(l, s.centre) >= 0.0);
    let separation = dot(n, s.centre) - dot(abs(n), half);
    if (separation > best) { best = separation; edge = i; across = n; }
  }
  if (edge < 3u) {
    // Nearest points of the segment and the box edge furthest along the axis.
    var e = select(-half, half, across >= vec3f(0.0));
    e[edge] = 0.0;
    let w = s.centre - e;
    let along = clamp(-(dot(w, s.half) - w[edge] * s.half[edge]) / (length2 - s.half[edge] * s.half[edge]), -1.0, 1.0);
    e[edge] = clamp(w[edge] + along * s.half[edge], -half[edge], half[edge]);
    let onSegment = s.centre + along * s.half;
    var count = 0u;
    addPoint(&count, 0.5 * (e + onSegment - s.radius * across), s.radius - dot(onSegment - e, across), 4u + edge, margin);
    return Touch(across, count);
  }
  // A segment that only grazes the box can miss the slabs by a rounding error; the clamp then falls back to its ends.
  let range = clamp(overFace(s, half, k), vec2f(-1.0), vec2f(1.0));
  return touchFace(s, half, k, side, range, margin);
}

/// Half the derivative, along the segment, of the squared distance to the box.
fn outsideSlope(s: Segment, half: vec3f, t: f32) -> f32 {
  let p = s.centre + t * s.half;
  return dot(p - clamp(p, -half, half), s.half);
}

fn largestOf(v: vec3f) -> u32 {
  return select(select(2u, 1u, v.y >= v.z), 0u, v.x >= v.y && v.x >= v.z);
}
