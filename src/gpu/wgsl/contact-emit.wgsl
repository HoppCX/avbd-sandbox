#import "types"
#import "math"
#import "manifold-hash"
// Shared by every contact kernel: bindings, the pair header, and the last stage, which warm-starts a fresh set of contact
// points from the previous step (Sec. 3.7) and appends the manifold.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> poses: array<Pose>;
@group(0) @binding(2) var<storage, read> bodies: array<Body>;
@group(0) @binding(3) var<storage, read> colliders: array<Collider>;
@group(0) @binding(4) var<storage, read_write> manifolds: array<Manifold>;
@group(0) @binding(5) var<storage, read> previous: array<Manifold>;
@group(0) @binding(6) var<storage, read> table: array<u32>;
@group(0) @binding(7) var<storage, read_write> counters: array<atomic<u32>, 16>;

const FEATURE_MASK: u32 = 0x7fffffffu;

/// All positions in the contact kernels are relative to A's centre of mass, in world axes. The arms stored in a contact are then
/// small numbers from the start, wherever in the world the pair is.
struct Pair {
  bodyA: u32,
  bodyB: u32,
  colliderA: u32,
  colliderB: u32,
  toB: vec3f,              // centre of mass of B relative to A's
  margin: f32,             // gaps up to this produce contacts
  friction: vec2f,
  size: f32,               // smaller bounding radius of the two: the scale of the matching tolerances
}

/// Contact points of the pair at hand: xyz = midpoint of the two witness points, w = depth along the normal.
var<private> points: array<vec4f, 4>;
var<private> features: array<u32, 4>;

fn makePair(a: u32, b: u32, bodyA: u32, bodyB: u32, frictionA: vec2f, frictionB: vec2f, size: f32) -> Pair {
  let pA = poses[bodyA].p;
  let pB = poses[bodyB].p;
  return Pair(bodyA, bodyB, a, b, pB.xyz - pA.xyz, pA.w + pB.w, sqrt(frictionA * frictionB) * params.frictionScale, size);
}

/// Last step's manifold of the same collider pair, or NONE.
fn findPrevious(a: u32, b: u32) -> u32 {
  var slot = manifoldKey(a, b) & params.hashMask;
  for (var probes = 0u; probes <= params.hashMask; probes++) {
    let entry = table[slot];
    if (entry == 0u) { return NONE; }
    if (previous[entry - 1u].colliderA == a && previous[entry - 1u].colliderB == b) { return entry - 1u; }
    slot = (slot + 1u) & params.hashMask;
  }
  return NONE;
}

fn inverseMass(body: u32) -> f32 {
  let m = bodies[body].x0p.w;
  return select(0.0, 1.0 / max(m, 1e-30), m > 0.0);
}

/// Contacts whose witness points moved less than this share of `size` between steps are the same contact.
const MATCH_TOLERANCE: f32 = 0.1;
/// A sticking contact whose two anchors drifted further apart than this has slid away and is anchored afresh.
const STICK_TOLERANCE: f32 = 0.05;

fn emitManifold(pair: Pair, n: vec3f, count: u32, old: u32) {
  let inverse = inverseMass(pair.bodyA) + inverseMass(pair.bodyB);
  if (count == 0u || inverse == 0.0) { return; }
  let slot = atomicAdd(&counters[CNT_MANIFOLDS], 1u);
  if (slot >= params.manifoldCapacity) {
    atomicAdd(&counters[CNT_MANIFOLDS_DROPPED], 1u);
    return;
  }
  atomicAdd(&counters[CNT_CONTACTS], count);
  manifolds[slot].bodyA = pair.bodyA;
  manifolds[slot].bodyB = pair.bodyB;
  manifolds[slot].colliderA = pair.colliderA;
  manifolds[slot].colliderB = pair.colliderB;
  manifolds[slot].n = n;
  manifolds[slot].count = count;
  manifolds[slot].friction = pair.friction;
  manifolds[slot].massScale = params.invDt * params.invDt / inverse;

  let basis = basisOf(n);
  var armsA: array<vec3f, 4>;
  var armsB: array<vec3f, 4>;
  for (var i = 0u; i < count; i++) {
    let halfDepth = 0.5 * points[i].w * n;
    armsA[i] = points[i].xyz + halfDepth;
    armsB[i] = points[i].xyz - halfDepth - pair.toB;
  }

  // Old arms carried along with their bodies. bodies[].x0q still holds the previous step's x^t, the pose the arms were made at.
  var oldCount = 0u;
  var oldA: array<vec3f, 4>;
  var oldB: array<vec3f, 4>;
  var oldBasis = basis;
  if (old != NONE) {
    oldCount = previous[old].count;
    oldBasis = basisOf(previous[old].n);
    let turnA = qmul(poses[pair.bodyA].q, qconj(bodies[pair.bodyA].x0q));
    let turnB = qmul(poses[pair.bodyB].q, qconj(bodies[pair.bodyB].x0q));
    for (var j = 0u; j < oldCount; j++) {
      oldA[j] = qrot(turnA, previous[old].c[j].rA);
      oldB[j] = qrot(turnB, previous[old].c[j].rB);
    }
  }

  // Same feature first; features are unique within a manifold. What is left goes to the nearest unclaimed old contact, measured on whichever body it moved less:
  // a sliding box keeps its corner, a box sliding under a corner does not.
  var source = array<u32, 4>(NONE, NONE, NONE, NONE);
  var claimed = 0u;
  for (var i = 0u; i < count; i++) {
    for (var j = 0u; j < oldCount; j++) {
      if ((previous[old].c[j].feature & FEATURE_MASK) == features[i]) {
        source[i] = j;
        claimed |= 1u << j;
        break;
      }
    }
  }
  for (var i = 0u; i < count; i++) {
    if (source[i] != NONE) { continue; }
    var best = MATCH_TOLERANCE * MATCH_TOLERANCE * pair.size * pair.size;
    for (var j = 0u; j < oldCount; j++) {
      if ((claimed & (1u << j)) != 0u) { continue; }
      let moveA = armsA[i] - oldA[j];
      let moveB = armsB[i] - oldB[j];
      let distance2 = min(dot(moveA, moveA), dot(moveB, moveB));
      if (distance2 < best) {
        best = distance2;
        source[i] = j;
      }
    }
    if (source[i] != NONE) { claimed |= 1u << source[i]; }
  }

  let drift = STICK_TOLERANCE * pair.size;
  for (var i = 0u; i < count; i++) {
    let depth = points[i].w;
    var lambda = vec3f(0.0);
    var k = vec3f(0.0);
    var slip = vec2f(0.0);
    // A contact that carried no load last step cannot have slipped, so static friction applies until the solver finds it on
    // the cone.
    var stick = CONTACT_STICK;
    if (source[i] != NONE) {
      let j = source[i];
      let force = previous[old].c[j].lambdaN * oldBasis.n + previous[old].c[j].lambdaT * oldBasis.t + previous[old].c[j].lambdaB * oldBasis.b;
      lambda = vec3f(max(dot(force, n), 0.0), dot(force, basis.t), dot(force, basis.b));
      // The tangents may have turned about the normal: keep the diagonal of the rotated tangential stiffness.
      let c = dot(oldBasis.t, basis.t);
      let s = dot(oldBasis.b, basis.t);
      let share = c * c / max(c * c + s * s, 1e-6);
      let kT = previous[old].c[j].kT;
      let kB = previous[old].c[j].kB;
      k = vec3f(previous[old].c[j].kN, mix(kB, kT, share), mix(kT, kB, share));

      let loaded = previous[old].c[j].lambdaN > 0.0;
      if (loaded) { stick = previous[old].c[j].feature & CONTACT_STICK; }
      if (loaded && stick != 0u && depth > -drift) {
        // Sec. 3.3: a sticking contact must not forget how far its two anchors have been pulled apart. The offset moves over to
        // the fresh witness points instead of keeping the old ones. For a contact that stays put both are the same, and a
        // sphere or capsule that rolls without slipping, which also sticks, gets the arms of where it touches now.
        let apart = oldA[j] - oldB[j] - pair.toB;
        let along = vec2f(dot(apart, basis.t), dot(apart, basis.b));
        if (dot(along, along) <= drift * drift) {
          slip = along;
          let shift = 0.5 * (along.x * basis.t + along.y * basis.b);
          armsA[i] += shift;
          armsB[i] -= shift;
        } else {
          stick = 0u;
        }
      }
    }
    manifolds[slot].c[i] = Contact(armsA[i], lambda.x, armsB[i], lambda.y,
      vec3f(depth - params.contactSlop, slip), lambda.z, k.x, k.y, k.z, features[i] | stick);
  }
}
