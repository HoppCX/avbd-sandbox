#import "types"
#import "mesh_contact"
// Contacts per body in CSR form: clear, count, (prefix sum by scan.ts), fill. An entry is two words, the manifold and the body on the other
// side, so that the colouring can walk the graph without touching the manifolds, which are 304 bytes apart.
// A contact with a triangle is in four lists. Body A finds the triangle there, TRIANGLE_ENTRY | t, and each corner body A: the corners
// are tied to each other by threads anyway.
// Only dynamic bodies get entries: nothing ever iterates over the contacts of the ground.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> adjacency: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read_write> cursor: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read> bodies: array<Body>;
@group(0) @binding(4) var<storage, read> counters: array<u32>;
@group(0) @binding(5) var<storage, read> manifolds: array<Manifold>;

@compute @workgroup_size(256)
fn clear(@builtin(global_invocation_id) gid: vec3u) {
  // One word past the last body, so that the scan leaves the total there.
  if (gid.x > params.bodyCount) { return; }
  atomicStore(&adjacency[params.adjContactOffsets + gid.x], 0u);
  if (gid.x < params.bodyCount) { atomicStore(&cursor[gid.x], 0u); }
}

fn manifoldCount() -> u32 { return min(counters[CNT_MANIFOLDS], params.manifoldCapacity); }
/// Of a triangle. bodyB is its first corner.
fn otherCorners(colliderB: u32) -> vec2u {
  let at = params.adjTriangles + 3u * (colliderB & ~TRIANGLE_BIT);
  return vec2u(atomicLoad(&adjacency[at + 1u]), atomicLoad(&adjacency[at + 2u]));
}
fn solved(body: u32) -> bool { return (bodies[body].flags & BF_DYNAMIC) != 0u; }

@compute @workgroup_size(64)
fn count(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= manifoldCount()) { return; }
  let a = manifolds[gid.x].bodyA;
  let b = manifolds[gid.x].bodyB;
  if (solved(a)) { atomicAdd(&adjacency[params.adjContactOffsets + a], 1u); }
  if (solved(b)) { atomicAdd(&adjacency[params.adjContactOffsets + b], 1u); }
  if (isTriangle(manifolds[gid.x].colliderB)) {
    let v = otherCorners(manifolds[gid.x].colliderB);
    if (solved(v.x)) { atomicAdd(&adjacency[params.adjContactOffsets + v.x], 1u); }
    if (solved(v.y)) { atomicAdd(&adjacency[params.adjContactOffsets + v.y], 1u); }
  }
}

fn insert(body: u32, manifold: u32, other: u32) {
  if (!solved(body)) { return; }
  let at = atomicLoad(&adjacency[params.adjContactOffsets + body]) + atomicAdd(&cursor[body], 1u);
  atomicStore(&adjacency[params.adjContactEntries + 2u * at], manifold);
  atomicStore(&adjacency[params.adjContactEntries + 2u * at + 1u], other);
}

@compute @workgroup_size(64)
fn fill(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= manifoldCount()) { return; }
  let a = manifolds[gid.x].bodyA;
  let b = manifolds[gid.x].bodyB;
  let onTriangle = isTriangle(manifolds[gid.x].colliderB);
  insert(a, gid.x, select(b, TRIANGLE_ENTRY | (manifolds[gid.x].colliderB & ~TRIANGLE_BIT), onTriangle));
  insert(b, gid.x, a);
  if (onTriangle) {
    let v = otherCorners(manifolds[gid.x].colliderB);
    insert(v.x, gid.x, a);
    insert(v.y, gid.x, a);
  }
}
