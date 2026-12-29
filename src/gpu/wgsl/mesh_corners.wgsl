#import "mesh_contact"

fn cornersOf(triangle: u32) -> vec3u {
  let at = params.adjTriangles + 3u * triangle;
  return vec3u(adjacency[at], adjacency[at + 1u], adjacency[at + 2u]);
}
