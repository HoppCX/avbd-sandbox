#import "contact-emit"
// Every collider against every plane. A scene has a handful of planes at most, so they stay out of the broadphase tree.

@group(0) @binding(8) var<uniform> planes: array<Collider, $PLANES>;
@group(0) @binding(9) var<storage, read> adjacency: array<u32>;

fn collides(collider: u32, plane: u32) -> bool {
  let body = colliders[collider].body;
  let other = planes[plane].body;
  if (body == other || ((bodies[body].flags | bodies[other].flags) & BF_DEAD) != 0u) { return false; }
  let family = colliders[collider].family;
  if (family != 0u && family == planes[plane].family) { return false; }
  let a = colliders[collider].groupMask;
  let b = planes[plane].groupMask;
  return (a & 0xffffu & (b >> 16u)) != 0u && (b & 0xffffu & (a >> 16u)) != 0u;
}

/// Jointed bodies skip collision with each other, planes included.
fn excluded(body: u32, other: u32) -> bool {
  let end = adjacency[params.adjExcludeOffsets + body + 1u];
  for (var i = adjacency[params.adjExcludeOffsets + body]; i < end; i++) {
    if (adjacency[params.adjExcludeEntries + i] == other) { return true; }
  }
  return false;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let collider = id.x;
  if (collider >= params.colliderCount) { return; }
  let shape = colliders[collider].shape;
  if (shape > SHAPE_CAPSULE) { return; }
  let body = colliders[collider].body;
  let bound = colliders[collider].half.w;
  let axis = vec3f(0.0, 1.0, 0.0);
  let centreNow = qrot(poses[body].q, colliders[collider].lp.xyz);

  for (var plane = 0u; plane < params.planeCount; plane++) {
    if (!collides(collider, plane)) { continue; }
    let other = planes[plane].body;
    var pair = makePair(collider, PLANE_BIT | plane, body, other, colliders[collider].friction, planes[plane].friction, bound);
    let up = qrot(qmul(poses[other].q, planes[plane].lq), axis);
    var level = pair.toB + qrot(poses[other].q, planes[plane].lp.xyz);
    if (dot(centreNow - level, up) - bound > pair.margin || excluded(body, other)) { continue; }

    var centre: vec3f;
    var turn: vec4f;
    var height: f32;
    for (var look = 0u; look <= MEETING_PASSES; look++) {
      let q = turnedAt(body, pair.when);
      centre = qrot(q, colliders[collider].lp.xyz);
      turn = qmul(q, colliders[collider].lq);
      height = dot(centre - level, up);
      let down = up * qmat(turn);
      let gap = height - dot(abs(down), colliders[collider].half.xyz) - colliders[collider].lp.w;
      let toB = pair.toB;
      if (look == MEETING_PASSES || !moveOn(&pair, gap, -up)) { break; }
      level += pair.toB - toB;
    }
    var count = 0u;
    if (shape == SHAPE_BOX) {
      count = boxPoints(centre, qmat(turn), colliders[collider].half.xyz, height, up, pair.margin);
    } else {
      let radius = colliders[collider].lp.w;
      let half = qrot(turn, vec3f(0.0, colliders[collider].half.y, 0.0));
      let ends = select(1u, 2u, shape == SHAPE_CAPSULE);
      for (var i = 0u; i < ends; i++) {
        let offset = select(-half, half, i == 1u);
        let gap = height + dot(offset, up) - radius;
        if (gap > pair.margin) { continue; }
        // Midway between the lowest point of the round and the plane.
        points[count] = vec4f(centre + offset - (radius + 0.5 * gap) * up, -gap);
        features[count] = i;
        count++;
      }
    }
    if (count > 0u) { emitManifold(pair, -up, count, findPrevious(collider, PLANE_BIT | plane)); }
  }
}

/// Corners within the margin. If more than four qualify, the corners of the face that looks at the plane most directly:
/// they include the deepest corner and are as far apart as the box allows. Feature = corner, one bit per axis.
fn boxPoints(centre: vec3f, axes: mat3x3f, half: vec3f, height: f32, up: vec3f, margin: f32) -> u32 {
  let slope = up * axes;
  let rise = slope * half;
  var near = 0u;
  for (var corner = 0u; corner < 8u; corner++) {
    if (height + dot(rise, cornerSigns(corner)) <= margin) { near |= 1u << corner; }
  }
  if (countOneBits(near) > 4u) {
    let steep = abs(slope);
    let k = select(select(2u, 1u, steep.y >= steep.z), 0u, steep.x >= steep.y && steep.x >= steep.z);
    // Corners whose bit k is set: 0xaa, 0xcc, 0xf0 for k = 0, 1, 2.
    let positive = select(select(0xf0u, 0xccu, k == 1u), 0xaau, k == 0u);
    near &= select(positive, ~positive, slope[k] > 0.0);
  }
  var count = 0u;
  for (var corner = 0u; corner < 8u; corner++) {
    if ((near & (1u << corner)) == 0u) { continue; }
    let signs = cornerSigns(corner);
    let gap = height + dot(rise, signs);
    points[count] = vec4f(centre + axes * (signs * half) - 0.5 * gap * up, -gap);
    features[count] = corner;
    count++;
  }
  return count;
}

fn cornerSigns(corner: u32) -> vec3f {
  return select(vec3f(-1.0), vec3f(1.0), (vec3u(corner) & vec3u(1u, 2u, 4u)) != vec3u(0u));
}
