#import "convex"
#import "plane-pair"
// Cylinders and hulls against every plane.

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let collider = id.x;
  if (collider >= params.colliderCount) { return; }
  let shape = colliders[collider].shape;
  if (shape != SHAPE_CYLINDER && shape != SHAPE_HULL) { return; }
  let body = colliders[collider].body;
  let bound = colliders[collider].half.w;
  let centreNow = qrot(poses[body].q, colliders[collider].lp.xyz);

  for (var plane = 0u; plane < params.planeCount; plane++) {
    if (!collides(collider, plane)) { continue; }
    let other = planes[plane].body;
    var pair = makePair(collider, PLANE_BIT | plane, body, other, colliders[collider].friction, planes[plane].friction, bound);
    let up = qrot(qmul(poses[other].q, planes[plane].lq), vec3f(0.0, 1.0, 0.0));
    var level = pair.toB + qrot(poses[other].q, planes[plane].lp.xyz);
    if (dot(centreNow - level, up) - bound > pair.margin || excluded(body, other)) { continue; }

    var centre: vec3f;
    var turn: vec4f;
    var a: Shape;
    for (var look = 0u; look <= MEETING_PASSES; look++) {
      let q = turnedAt(body, pair.when);
      centre = qrot(q, colliders[collider].lp.xyz);
      turn = qmul(q, colliders[collider].lq);
      if (shape == SHAPE_HULL) { a = placePolyhedron(collider, turn, centre, 0u); } else { a = placeRound(collider, turn, centre); }
      let toB = pair.toB;
      if (look == MEETING_PASSES || !moveOn(&pair, -reachOf(a, -up) - dot(level, up), -up)) { break; }
      level += pair.toB - toB;
    }
    begin(pair.margin);
    if (shape == SHAPE_HULL) {
      cornersOnPlane(a, up, level, pair.margin);
    } else {
      onPlane(a, -up, vec4f(up, dot(up, level)));
    }
    emitChosen(pair, -up, false, findPrevious(collider, PLANE_BIT | plane));
  }
}

/// If more than four corners are near enough, those of the face that looks at the plane most directly, and the deepest. One on the far side would only
/// take the place of a corner that can touch.
fn cornersOnPlane(a: Shape, up: vec3f, level: vec3f, margin: f32) {
  var near = 0u;
  var chosen = 0u;       // one bit per corner
  var most = -1e30;
  for (var i = 0u; i < a.V; i++) {
    let depth = dot(level - cornerOf(a, i), up);
    if (depth >= -margin) { near++; }
    if (depth > most) { most = depth; chosen = 1u << i; }
  }
  if (near > 4u) {
    let fan = loopOf(a, opposed(a, up));
    for (var k = 0u; k < fan.y + 2u; k++) { chosen |= 1u << loopCorner(a, fan, k); }
  } else {
    chosen = 0xffffffffu;
  }
  for (var i = 0u; i < a.V; i++) {
    if ((chosen & (1u << i)) != 0u) { put(cornerOf(a, i), dot(level - cornerOf(a, i), up), i); }
  }
}

/// The lowest points of the cap that looks down, and the other end of the line a lying cylinder rests on.
fn onPlane(a: Shape, n: vec3f, ground: vec4f) {
  let t = dot(n, a.a);
  let end = select(-1.0, 1.0, t >= 0.0);
  capPoints(a, end, ground, 1.0, n);
  for (var k = 0u; k < 4u; k++) { put(cap[k].xyz, cap[k].w, capNames[k]); }
  let l = sqrt(max(0.0, 1.0 - t * t));
  if (candidates == 4u || l < 1e-3) { return; }
  let p = a.c - end * a.h * a.a + a.r * (n - t * a.a) / l;
  put(p, ground.w - dot(ground.xyz, p), select(HIGH, LOW, end > 0.0));
}
