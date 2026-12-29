// The head of a pair for the kernels of cylinders and hulls: what narrow-round.wgsl does before it looks at the shapes.

@group(0) @binding(8) var<storage, read> pairs: array<vec2u>;

struct Placed { qA: vec4f, qB: vec4f, centreA: vec3f, centreB: vec3f, near: bool }

fn otherPair(i: u32) -> vec2u {
  if (i >= min(atomicLoad(&counters[CNT_PAIRS_OTHER]), params.pairCapacity)) { return vec2u(NONE); }
  let entry = pairs[params.pairCapacity - 1u - i];
  return vec2u(min(entry.x, entry.y), max(entry.x, entry.y));
}

fn pairOf(a: u32, b: u32) -> Pair {
  return makePair(a, b, colliders[a].body, colliders[b].body, colliders[a].friction, colliders[b].friction, min(colliders[a].half.w, colliders[b].half.w));
}

/// Where both shapes are at the time pair.when.
fn placePair(pair: Pair) -> Placed {
  let a = pair.colliderA;
  let b = pair.colliderB;
  let turnA = turnedAt(pair.bodyA, pair.when);
  let turnB = turnedAt(pair.bodyB, pair.when);
  let centreA = qrot(turnA, colliders[a].lp.xyz);
  let centreB = pair.toB + qrot(turnB, colliders[b].lp.xyz);
  let d = centreB - centreA;
  let reach = colliders[a].half.w + colliders[b].half.w + pair.margin;
  return Placed(qmul(turnA, colliders[a].lq), qmul(turnB, colliders[b].lq), centreA, centreB, dot(d, d) <= reach * reach);
}

/// A normal of a face is as good as another one that is better by less than this.
fn toleranceFor(a: Shape, b: Shape) -> f32 { return 0.01 * min(min(a.size, b.size), 0.2) + 0.1 * params.contactSlop; }
