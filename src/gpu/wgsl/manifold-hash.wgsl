// Where a collider pair starts probing in the manifold hash. Entries are manifold index + 1, 0 is empty. The keys are not
// stored in the table: a probe compares the collider indices in the manifold itself.
//
// Word 0 of the table is the number of slots in use minus one, a mask; the slots follow it. The part in use grows with the number of manifolds, not
// with the size of the buffers, and has at least two slots for each.
const SLOTS: u32 = 1u;
fn hashMaskFor(count: u32, most: u32) -> u32 {
  let slots = max(2u * count, 64u);
  return min((1u << (32u - countLeadingZeros(slots - 1u))) - 1u, most);
}
fn manifoldKey(colliderA: u32, colliderB: u32) -> u32 {
  var h = (colliderA * 0x9e3779b1u) ^ (colliderB * 0x85ebca77u);
  h ^= h >> 15u;
  h *= 0x2c1b3c6du;
  h ^= h >> 12u;
  return h;
}
