// Where a collider pair starts probing in the manifold hash. Entries are manifold index + 1, 0 is empty. The keys are not
// stored in the table: a probe compares the collider indices in the manifold itself.
fn manifoldKey(colliderA: u32, colliderB: u32) -> u32 {
  var h = (colliderA * 0x9e3779b1u) ^ (colliderB * 0x85ebca77u);
  h ^= h >> 15u;
  h *= 0x2c1b3c6du;
  h ^= h >> 12u;
  return h;
}
