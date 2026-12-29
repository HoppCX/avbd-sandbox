// Candidate pairs from the tree. One invocation per sorted leaf.
//
// A leaf only looks at the leaves behind it in sorted order, starting at its right neighbour instead of the root, so each pair is
// found exactly once and half of the walk disappears. Because large colliders sort last (bvh_keys.wgsl), it is always the many small
// ones that find the few big ones: a floor under 100,000 boxes costs each box one extra test rather than costing one
// invocation 100,000.
#import "types"
#import "bvh_tree"

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> bvh: array<Aabb>;
@group(0) @binding(2) var<storage, read> leaves: array<u32>;
@group(0) @binding(3) var<storage, read> colliders: array<Collider>;
@group(0) @binding(4) var<storage, read> adjacency: array<u32>;
@group(0) @binding(5) var<storage, read_write> pairs: array<vec2u>;
@group(0) @binding(6) var<storage, read_write> counters: array<atomic<u32>, 16>;

// Pairs are collected here and written in batches, which cuts the traffic on the three global counters.
const BATCH: u32 = 16u;
const BOX_BIT: u32 = 0x80000000u;
var<private> found: array<u32, BATCH>;
var<private> foundCount: u32;

/// Box-box pairs grow from the front of the buffer, all others from the back. Admission is by a single ticket counter over both kinds:
/// as no more than pairCapacity tickets are honoured, the two fronts can meet but never cross. The tickets live in
/// CNT_PAIRS_DROPPED until pairs_args.wgsl turns them into the number of dropped pairs.
fn flush(self_: u32) {
  let ticket = atomicAdd(&counters[CNT_PAIRS_DROPPED], foundCount);
  let admitted = min(foundCount, params.pairCapacity - min(ticket, params.pairCapacity));
  var boxes = 0u;
  for (var k = 0u; k < admitted; k++) { boxes += found[k] >> 31u; }
  var front = 0u;
  var back = 0u;
  if (boxes > 0u) { front = atomicAdd(&counters[CNT_PAIRS_BOX], boxes); }
  if (boxes < admitted) { back = atomicAdd(&counters[CNT_PAIRS_OTHER], admitted - boxes); }
  for (var k = 0u; k < admitted; k++) {
    let other = found[k] & ~BOX_BIT;
    let pair = vec2u(min(self_, other), max(self_, other));
    if ((found[k] & BOX_BIT) != 0u) {
      pairs[front] = pair;
      front++;
    } else {
      pairs[params.pairCapacity - 1u - back] = pair;
      back++;
    }
  }
  foundCount = 0u;
}

fn excluded(a: u32, b: u32) -> bool {
  let at = params.adjExcludeOffsets;
  let ra = vec2u(adjacency[at + a], adjacency[at + a + 1u]);
  let rb = vec2u(adjacency[at + b], adjacency[at + b + 1u]);
  // Both bodies list each other. Search the shorter list: a static anchor can have thousands of partners.
  let useA = ra.y - ra.x <= rb.y - rb.x;
  let range = select(rb, ra, useA);
  let wanted = select(a, b, useA);
  for (var k = range.x; k < range.y; k++) {
    if (adjacency[params.adjExcludeEntries + k] == wanted) { return true; }
  }
  return false;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let slot = id.x;
  let count = params.colliderCount;
  if (slot >= count) { return; }
  let box = bvh[slot];
  if (box.lo.x > box.hi.x) { return; }
  let i = leaves[slot];
  let body = colliders[i].body;
  let groupMask = colliders[i].groupMask;
  let family = colliders[i].family;
  let isBox = colliders[i].shape == SHAPE_BOX;
  let tag = box.lo.w;

  let leafCount = params.bvhLeafCount;
  let top = treeTop(leafCount);
  var at = treeSkip(0u, slot, top);
  while ((at.index << (2u * at.level)) < count) {
    let node = bvh[levelStart(leafCount, at.level) + at.index];
    let touches = all(box.lo.xyz <= node.hi.xyz) && all(node.lo.xyz <= box.hi.xyz);
    let pointless = tag != TAG_NONE && node.lo.w == tag && node.hi.w == tag;
    if (touches && !pointless) {
      if (at.level > 0u) {
        at = TreeCursor(at.level - 1u, at.index * 4u);
        continue;
      }
      let j = leaves[at.index];
      let otherBody = colliders[j].body;
      let otherMask = colliders[j].groupMask;
      let agree = ((groupMask | otherMask) & SURFACE_GROUP) == 0u && (groupMask & (otherMask >> 16u)) != 0u && (otherMask & 0xffffu & (groupMask >> 16u)) != 0u;
      let related = body == otherBody || (family != 0u && family == colliders[j].family) || (tag == TAG_STATIC && node.lo.w == TAG_STATIC);
      if (agree && !related && !excluded(body, otherBody)) {
        found[foundCount] = j | select(0u, BOX_BIT, isBox && colliders[j].shape == SHAPE_BOX);
        foundCount++;
        if (foundCount == BATCH) { flush(i); }
      }
    }
    at = treeSkip(at.level, at.index, top);
  }
  if (foundCount > 0u) { flush(i); }
}
