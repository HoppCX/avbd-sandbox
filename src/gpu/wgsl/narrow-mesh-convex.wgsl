// The contacts of cylinders and hulls with cloth, on top of all others. See narrow-mesh.wgsl. The mirror of convexTouch() in src/cpu/triangle.ts.
#import "narrow-mesh"
#import "hull"

/// How much further a cap may reach on one side than in its middle and still count as lying flat, metres.
const FLAT: f32 = 0.002;
/// Rounds of the search for the lowest point of an edge. Two are enough for most hulls, as many as this for a cylinder that is cut at a slant.
const CUTS: u32 = 8u;

struct Convex { center: vec3f, r: mat3x3f, hull: Hull, isHull: bool, radius: f32, half: f32 }
var<private> convex: Convex;

/// How far a point is outside, along the normal of the face it is furthest beyond (xyz), and that distance (w). Negative inside. It is a convex function of
/// the point, which makes its lowest value along an edge easy to find.
fn outside(p: vec3f) -> vec4f {
  let l = transpose(convex.r) * (p - convex.center);
  var far = vec4f(0.0, 0.0, 0.0, -1e30);
  if (convex.isHull) {
    for (var f = 0u; f < convex.hull.F; f++) {
      let plane = hullPlane(convex.hull, f);
      let d = dot(plane.xyz, l) - plane.w;
      if (d > far.w) { far = vec4f(plane.xyz, d); }
    }
  } else {
    let across = length(l.xz);
    far = vec4f(0.0, select(1.0, -1.0, l.y < 0.0), 0.0, abs(l.y) - convex.half);
    if (across - convex.radius > far.w && across > 1e-9) { far = vec4f(l.x / across, 0.0, l.z / across, across - convex.radius); }
  }
  return vec4f(convex.r * far.xyz, far.w);
}

/// Height of a point of the shape over the triangle; it becomes a candidate if it is near and over its face.
fn pointTouch(local: vec3f, limit: f32, feature: u32) -> f32 {
  let p = convex.center + convex.r * local;
  let d = side * dot(normal, p - tri[0]);
  if (d - thick > margin || d < -limit) { return d; }
  let c = closest(p - side * d * normal);
  if (c.edge == NONE && c.corner == NONE) { propose(-side * normal, p, c.w, thick - d, feature); }
  return d;
}

fn convexTouch(collider: u32, center: vec3f, r: mat3x3f, size: f32, closed: bool) {
  convex.center = center;
  convex.r = r;
  convex.isHull = colliders[collider].shape == SHAPE_HULL;
  convex.radius = size;
  convex.half = colliders[collider].half.y;
  var inner = min(convex.radius, convex.half);
  if (convex.isHull) {
    convex.hull = hullAt(colliders[collider].hull, colliders[collider].sizes);
    inner = 1e30;
    for (var f = 0u; f < convex.hull.F; f++) { inner = min(inner, hullPlane(convex.hull, f).w); }
  }
  let limit = select(inner + thick + held, min(inner + thick + held, 3.0 * thick + margin), closed);

  // How far the shape reaches through the sheet, and what of it lies over the face.
  var lowest = 1e30;
  if (convex.isHull) {
    for (var v = 0u; v < convex.hull.V; v++) { lowest = min(lowest, pointTouch(hullVertex(convex.hull, v), limit, 32u + v)); }
  } else {
    // The lowest point of the rim and those a quarter turn on. On a cap that lies flat every one is the lowest, so they stay where they are on it.
    var u = -side * (transpose(r) * normal).xz;
    let slant = length(u);
    u = select(u / max(slant, 1e-9), vec2f(1.0, 0.0), slant * size < FLAT);
    for (var i = 0u; i < 4u; i++) {
      lowest = min(lowest, pointTouch(vec3f(u.x * size, -convex.half, u.y * size), limit, 32u + 2u * i));
      lowest = min(lowest, pointTouch(vec3f(u.x * size, convex.half, u.y * size), limit, 33u + 2u * i));
      u = vec2f(-u.y, u.x);
    }
  }

  var corners: array<vec4f, 3>;
  for (var k = 0u; k < 3u; k++) {
    corners[k] = outside(tri[k]);
    let gap = corners[k].w;
    if (gap - thick > margin || !ownsCorner(k)) { continue; }
    propose(corners[k].xyz, tri[k] - gap * corners[k].xyz, vec3f(f32(k == 0u), f32(k == 1u), f32(k == 2u)), thick - gap, 9u + k);
  }

  for (var k = 0u; k < 3u; k++) {
    if ((edges & (1u << k)) == 0u) { continue; }
    let next = (k + 1u) % 3u;
    let d = tri[next] - tri[k];
    let level = 1e-3 * length(d);
    var low = 0.0;
    var high = 1.0;
    var atLow = corners[k];
    var atHigh = corners[next];
    var down = dot(atLow.xyz, d);
    var up = dot(atHigh.xyz, d);
    if (down > -level || up < level) { continue; }   // lowest at a corner
    var s = 0.0;
    var least = 0.0;
    for (var n = 0u; n < CUTS; n++) {
      // Where the planes at the two ends meet the edge at the same height. Nothing between them is lower.
      s = clamp((atLow.w - atHigh.w + up * high - down * low) / (up - down), low, high);
      least = atLow.w + down * (s - low);
      let now = outside(tri[k] + s * d);
      let slope = dot(now.xyz, d);
      if (now.w - least < 2e-6) { break; }
      if (slope < 0.0) {
        low = s;
        atLow = now;
        down = slope;
      } else {
        high = s;
        atHigh = now;
        up = slope;
      }
    }
    // The direction between the two that is square to the edge.
    var m = mix(atHigh.xyz, atLow.xyz, up / (up - down));
    let l = length(m);
    if (l < 0.3) { continue; }   // through a thin plate from one face to the other
    m /= l;
    let gap = least / l;
    // The way out is no longer than along the normal of the triangle, or this is not what touches.
    if (gap - thick > margin || gap < -limit || gap < min(lowest, thick) - 1e-3) { continue; }
    propose(m, tri[k] + s * d - gap * m, onEdge(k, s), thick - gap, 16u + k);
  }
}
