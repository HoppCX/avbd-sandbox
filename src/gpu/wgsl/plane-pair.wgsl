// Which colliders meet which planes. Imported by the kernels that know the shapes, behind contact-emit.wgsl.

@group(0) @binding(8) var<uniform> planes: array<Collider, $PLANES>;
@group(0) @binding(9) var<storage, read> adjacency: array<u32>;

fn collides(collider: u32, plane: u32) -> bool {
  let body = colliders[collider].body;
  let other = planes[plane].body;
  if (body == other || ((bodies[body].flags | bodies[other].flags) & BF_DEAD) != 0u) { return false; }
  let family = colliders[collider].family;
  if (family != 0u && family == planes[plane].family) { return false; }
  let a = colliders[collider].groupMask;
  let b = planes[plane].groupMask;
  return (a & 0xffffu & (b >> 16u)) != 0u && (b & 0xffffu & (a >> 16u)) != 0u;
}

/// Jointed bodies skip collision with each other, planes included.
fn excluded(body: u32, other: u32) -> bool {
  let end = adjacency[params.adjExcludeOffsets + body + 1u];
  for (var i = adjacency[params.adjExcludeOffsets + body]; i < end; i++) {
    if (adjacency[params.adjExcludeEntries + i] == other) { return true; }
  }
  return false;
}
