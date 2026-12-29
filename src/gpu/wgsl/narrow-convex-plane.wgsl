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
  let q = poses[body].q;
  let centre = qrot(q, colliders[collider].lp.xyz);
  let turn = qmul(q, colliders[collider].lq);

  for (var plane = 0u; plane < params.planeCount; plane++) {
    if (!collides(collider, plane)) { continue; }
    let other = planes[plane].body;
    let pair = makePair(collider, PLANE_BIT | plane, body, other, colliders[collider].friction, planes[plane].friction, bound);
    let up = qrot(qmul(poses[other].q, planes[plane].lq), vec3f(0.0, 1.0, 0.0));
    let level = pair.toB + qrot(poses[other].q, planes[plane].lp.xyz);
    if (dot(centre - level, up) - bound > pair.margin || excluded(body, other)) { continue; }

    begin(pair.margin);
    if (shape == SHAPE_HULL) {
      let hull = hullAt(colliders[collider].hull, colliders[collider].sizes);
      let axes = qmat(turn);
      for (var i = 0u; i < hull.V; i++) {
        let p = centre + axes * hullVertex(hull, i);
        put(p, dot(level - p, up), i);
      }
    } else {
      onPlane(placeRound(collider, turn, centre), -up, vec4f(up, dot(up, level)));
    }
    emitChosen(pair, -up, false, findPrevious(collider, PLANE_BIT | plane));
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
