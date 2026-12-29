#import "mesh_contact"

fn cornersOf(colliderB: u32) -> vec3u {
  let at = params.adjTriangles + 3u * (colliderB & ~TRIANGLE_BIT);
  return vec3u(adjacency[at], adjacency[at + 1u], adjacency[at + 2u]);
}
