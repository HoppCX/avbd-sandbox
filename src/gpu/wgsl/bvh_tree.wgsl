// Index arithmetic of the implicit 4-ary tree (docs/ARCHITECTURE.md, "Broadphase tree"). No bindings, so anyone can import it.
//
// Level 0 is the leaves, stored first. With L leaves (a power of four) level l has L / 4^l nodes, and node j of level l covers the
// sorted leaves [j 4^l, (j + 1) 4^l). A depth-first walk needs no stack: having finished node j, the next one is j + 1, or its
// ancestor whenever j + 1 starts a new family of siblings.

/// Node tags, kept in Aabb.lo.w (minimum over the subtree) and Aabb.hi.w (maximum). Two colliders with the same non-zero tag never
/// collide: all non-dynamic ones share TAG_STATIC, dynamic ones carry their family. A node with a single tag in it can be skipped whole
/// by a query with that tag, which prunes scenery against scenery and a cloth against itself.
const TAG_STATIC: f32 = -1.0;
const TAG_NONE: f32 = 0.0;
const TAG_EMPTY: f32 = 1e18;

fn colliderTag(family: u32, dynamic: bool) -> f32 {
  if (!dynamic) { return TAG_STATIC; }
  // Families above 2^24 are not exact in f32. They go without pruning and are compared exactly at the leaf.
  return select(TAG_NONE, f32(family), family < 0x1000000u);
}

struct TreeCursor {
  level: u32,
  index: u32,              // within the level
}

/// First node of a level: L + L/4 + ... = 4/3 (L - L / 4^level).
fn levelStart(leafCount: u32, level: u32) -> u32 {
  return (leafCount - (leafCount >> (2u * level))) / 3u * 4u;
}

fn treeTop(leafCount: u32) -> u32 { return countTrailingZeros(leafCount) / 2u; }

/// Successor in depth-first order, skipping the subtree under the current node. Past the last node this climbs to (top, 1).
fn treeSkip(level: u32, index: u32, top: u32) -> TreeCursor {
  let next = index + 1u;
  let up = min(countTrailingZeros(next) / 2u, top - level);
  return TreeCursor(level + up, next >> (2u * up));
}
