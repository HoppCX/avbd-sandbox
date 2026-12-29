#import "contact-segment"
// Every pair that is not box against box: spheres, capsules, and either of them against a box, in either order.

@group(0) @binding(8) var<storage, read> pairs: array<vec2u>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= min(atomicLoad(&counters[CNT_PAIRS_OTHER]), params.pairCapacity)) { return; }
  let entry = pairs[params.pairCapacity - 1u - id.x];
  let a = min(entry.x, entry.y);
  let b = max(entry.x, entry.y);
  let shapeA = colliders[a].shape;
  let shapeB = colliders[b].shape;
  if (max(shapeA, shapeB) > SHAPE_CAPSULE || (shapeA == SHAPE_BOX && shapeB == SHAPE_BOX)) { return; }

  let bodyA = colliders[a].body;
  let bodyB = colliders[b].body;
  let boundA = colliders[a].half.w;
  let boundB = colliders[b].half.w;
  var pair = makePair(a, b, bodyA, bodyB, colliders[a].friction, colliders[b].friction, min(boundA, boundB));
  let reach = boundA + boundB + pair.margin;

  var touch: Touch;
  for (var look = 0u; look <= MEETING_PASSES; look++) {
    let turnA = turnedAt(bodyA, pair.when);
    let turnB = turnedAt(bodyB, pair.when);
    let centreA = qrot(turnA, colliders[a].lp.xyz);
    let centreB = pair.toB + qrot(turnB, colliders[b].lp.xyz);
    let d = centreB - centreA;
    if (dot(d, d) > reach * reach) { return; }
    let qA = qmul(turnA, colliders[a].lq);
    let qB = qmul(turnB, colliders[b].lq);
    if (shapeA == SHAPE_BOX) {
      touch = roundOnBox(b, qB, centreB, a, qA, centreA, pair.margin);
    } else if (shapeB == SHAPE_BOX) {
      touch = roundOnBox(a, qA, centreA, b, qB, centreB, pair.margin);
      touch.normal = -touch.normal;
    } else {
      touch = touchSegments(
        Segment(centreA, qrot(qA, vec3f(0.0, colliders[a].half.y, 0.0)), colliders[a].lp.w),
        Segment(centreB, qrot(qB, vec3f(0.0, colliders[b].half.y, 0.0)), colliders[b].lp.w), pair.margin);
    }
    if (touch.count == 0u) { return; }
    var gap = -points[0].w;
    for (var i = 1u; i < touch.count; i++) { gap = min(gap, -points[i].w); }
    if (look == MEETING_PASSES || !moveOn(&pair, gap, touch.normal)) { break; }
  }
  emitManifold(pair, touch.normal, touch.count, findPrevious(a, b));
}

/// Works in the box's frame and returns to the pair's. The normal points from the box to the round shape.
fn roundOnBox(round: u32, qRound: vec4f, centreRound: vec3f, box: u32, qBox: vec4f, centreBox: vec3f, margin: f32) -> Touch {
  let axis = qrot(qRound, vec3f(0.0, colliders[round].half.y, 0.0));
  let local = Segment(qrotInv(qBox, centreRound - centreBox), qrotInv(qBox, axis), colliders[round].lp.w);
  var touch = touchBox(local, colliders[box].half.xyz, margin);
  for (var i = 0u; i < touch.count; i++) {
    points[i] = vec4f(centreBox + qrot(qBox, points[i].xyz), points[i].w);
  }
  touch.normal = qrot(qBox, touch.normal);
  return touch;
}
