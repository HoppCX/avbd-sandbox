#import "types"
#import "history"
// The contacts at the start of a segment, reduced to what the narrowphase reads of the previous step: 128 bytes a manifold instead of 304.
//
//   colliderA, colliderB, normal, count, then 7 words per contact:
//   lambdaN | lambdaT, lambdaB relative to it | kN, kT | arm on A, 3 halves | from the anchor on B to that on A, 3 halves | feature and stick bit
//
// Both friction rows share one stiffness. An arm on the ground can be long, and half precision leaves it wrong by millimetres. The gap between
// the anchors is what friction remembers. It is stored on its own, so it is right all the same.

@group(0) @binding(0) var<uniform> place: Place;
@group(0) @binding(1) var<storage, read_write> kept: array<u32>;
@group(0) @binding(2) var<storage, read_write> manifolds: array<Manifold>;
@group(0) @binding(3) var<storage, read_write> counters: array<u32, 16>;
@group(0) @binding(4) var<storage, read> bodies: array<Body>;
@group(0) @binding(5) var<storage, read> colliders: array<Collider>;
@group(0) @binding(6) var<uniform> planes: array<Collider, $PLANES>;

const HEAD: u32 = 8u;
const MOST_FRICTION: f32 = 8.0;

/// Stiffness to 0.1 %, over the range of f32 that it can have.
fn packStiffness(k: vec2f) -> u32 { return pack2x16unorm(select(vec2f(0.0), (log2(max(k, vec2f(1e-18))) + 60.0) / 128.0, k > vec2f(1e-18))); }
fn unpackStiffness(w: u32) -> vec2f {
  let v = unpack2x16unorm(w);
  return select(vec2f(0.0), exp2(v * 128.0 - 60.0), v > vec2f(0.0));
}

fn packNormal(n: vec3f) -> u32 {
  let p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));
  let folded = (1.0 - abs(p.yx)) * select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));
  return pack2x16snorm(select(p, folded, n.z < 0.0));
}
fn unpackNormal(w: u32) -> vec3f {
  let p = unpack2x16snorm(w);
  let z = 1.0 - abs(p.x) - abs(p.y);
  let folded = (1.0 - abs(p.yx)) * select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));
  return normalize(vec3f(select(p, folded, z < 0.0), z));
}

fn bodyOf(collider: u32) -> u32 {
  if ((collider & PLANE_BIT) != 0u) { return planes[collider & ~PLANE_BIT].body; }
  return colliders[collider].body;
}

/// How the centre of B lay from that of A when the arms were made.
fn towardsB(colliderA: u32, colliderB: u32) -> vec3f {
  // On a triangle rB is no arm but three weights. They keep a thousandth of its size.
  if ((colliderB & (TRIANGLE_BIT | PLANE_BIT)) == TRIANGLE_BIT) { return vec3f(0.0); }
  return bodies[bodyOf(colliderB)].x0p.xyz - bodies[bodyOf(colliderA)].x0p.xyz;
}

@compute @workgroup_size(64)
fn keep(@builtin(global_invocation_id) gid: vec3u) {
  let m = gid.x;
  if (m == 0u) { kept[place.manifolds] = min(counters[CNT_MANIFOLDS], place.manifoldCapacity); }
  if (m >= min(counters[CNT_MANIFOLDS], place.manifoldCapacity)) { return; }
  let at = place.manifolds + HEAD + m * KEPT_MANIFOLD;
  let count = clamp(manifolds[m].count, 1u, 4u);
  kept[at] = manifolds[m].colliderA;
  kept[at + 1u] = manifolds[m].colliderB;
  kept[at + 2u] = packNormal(manifolds[m].n);
  kept[at + 3u] = count;
  let toB = towardsB(manifolds[m].colliderA, manifolds[m].colliderB);
  for (var c = 0u; c < count; c++) {
    let contact = manifolds[m].c[c];
    let to = at + 4u + c * 7u;
    let gap = contact.rA - contact.rB - toB;
    kept[to] = bitcast<u32>(contact.lambdaN);
    kept[to + 1u] = pack2x16snorm(vec2f(contact.lambdaT, contact.lambdaB) / max(abs(contact.lambdaN) * MOST_FRICTION, 1e-30));
    kept[to + 2u] = packStiffness(vec2f(contact.kN, contact.kT));
    kept[to + 3u] = pack2x16float(contact.rA.xy);
    kept[to + 4u] = pack2x16float(vec2f(contact.rA.z, gap.x));
    kept[to + 5u] = pack2x16float(gap.yz);
    kept[to + 6u] = contact.feature;
  }
}

@compute @workgroup_size(64)
fn restore(@builtin(global_invocation_id) gid: vec3u) {
  let m = gid.x;
  let stored = min(kept[place.manifolds], arrayLength(&manifolds));
  if (m == 0u) { counters[CNT_MANIFOLDS] = stored; }
  if (m >= stored) { return; }
  let at = place.manifolds + HEAD + m * KEPT_MANIFOLD;
  let count = kept[at + 3u];
  manifolds[m].colliderA = kept[at];
  manifolds[m].colliderB = kept[at + 1u];
  manifolds[m].n = unpackNormal(kept[at + 2u]);
  manifolds[m].count = count;
  let toB = towardsB(manifolds[m].colliderA, manifolds[m].colliderB);
  for (var c = 0u; c < count; c++) {
    let from_ = at + 4u + c * 7u;
    let lambdaN = bitcast<f32>(kept[from_]);
    let tangent = unpack2x16snorm(kept[from_ + 1u]) * (abs(lambdaN) * MOST_FRICTION);
    let k = unpackStiffness(kept[from_ + 2u]);
    let zx = unpack2x16float(kept[from_ + 4u]);
    let rA = vec3f(unpack2x16float(kept[from_ + 3u]), zx.x);
    let gap = vec3f(zx.y, unpack2x16float(kept[from_ + 5u]));
    manifolds[m].c[c] = Contact(rA, lambdaN, rA - gap - toB, tangent.x, vec3f(0.0), tangent.y, k.x, k.y, k.y, kept[from_ + 6u]);
  }
}
