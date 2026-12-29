// The head of a pair for the kernels of cylinders and hulls: what narrow-round.wgsl does before it looks at the shapes.

@group(0) @binding(8) var<storage, read> pairs: array<vec2u>;

struct Placed { pair: Pair, qA: vec4f, qB: vec4f, centreA: vec3f, centreB: vec3f, near: bool }

fn otherPair(i: u32) -> vec2u {
  if (i >= min(atomicLoad(&counters[CNT_PAIRS_OTHER]), params.pairCapacity)) { return vec2u(NONE); }
  let entry = pairs[params.pairCapacity - 1u - i];
  return vec2u(min(entry.x, entry.y), max(entry.x, entry.y));
}

fn placePair(a: u32, b: u32) -> Placed {
  let bodyA = colliders[a].body;
  let bodyB = colliders[b].body;
  let boundA = colliders[a].half.w;
  let boundB = colliders[b].half.w;
  let pair = makePair(a, b, bodyA, bodyB, colliders[a].friction, colliders[b].friction, min(boundA, boundB));
  let centreA = qrot(poses[bodyA].q, colliders[a].lp.xyz);
  let centreB = pair.toB + qrot(poses[bodyB].q, colliders[b].lp.xyz);
  let d = centreB - centreA;
  let reach = boundA + boundB + pair.margin;
  return Placed(pair, qmul(poses[bodyA].q, colliders[a].lq), qmul(poses[bodyB].q, colliders[b].lq), centreA, centreB, dot(d, d) <= reach * reach);
}

/// A normal of a face is as good as another one that is better by less than this.
fn toleranceFor(a: Shape, b: Shape) -> f32 { return 0.01 * min(min(a.size, b.size), 0.2) + 0.1 * params.contactSlop; }
