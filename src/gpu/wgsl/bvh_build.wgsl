// Builds four tree levels per dispatch. Each workgroup owns 256 consecutive nodes of the input level, which is exactly one complete
// subtree, and folds them 4:1 four times: 64 parents, then 16, 4 and 1. 65,536 leaves take two dispatches, 16 million three.
//
// `fromLeaves` additionally writes level 0 itself from the sorted colliders. Leaves past the last collider get an empty box, the
// identity of the union, so they need no special case further up.
#import "types"
#import "bvh_stats"
#import "bvh_tree"

struct Input { level: u32 }

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<uniform> input: Input;
@group(0) @binding(2) var<storage, read_write> bvh: array<Aabb>;
@group(0) @binding(3) var<storage, read> aabbs: array<Aabb>;
@group(0) @binding(4) var<storage, read_write> leaves: array<u32>;

var<workgroup> box: array<Aabb, 64>;
/// The node this lane computed last.
var<private> next: Aabb;

fn emptyBox() -> Aabb { return Aabb(vec4f(vec3f(FAR), TAG_EMPTY), vec4f(vec3f(-FAR), -TAG_EMPTY)); }
fn join(a: Aabb, b: Aabb) -> Aabb { return Aabb(min(a.lo, b.lo), max(a.hi, b.hi)); }

fn leafBox(slot: u32) -> Aabb {
  if (slot < params.colliderCount) { return aabbs[leaves[slot]]; }
  leaves[slot] = NONE;
  return emptyBox();
}

/// Folds the 64 boxes in workgroup memory into levels above `level`, which is the level `box` currently holds.
fn fold(group: u32, lane: u32, level: u32) {
  let L = params.bvhLeafCount;
  let top = treeTop(L);
  for (var up = 0u; up < 4u; up++) {
    let count = 64u >> (2u * up);
    let at = level + up;
    let j = group * count + lane;
    if (lane < count && at <= top && j < (L >> (2u * at))) {
      if (up > 0u) {
        next = join(join(box[4u * lane], box[4u * lane + 1u]), join(box[4u * lane + 2u], box[4u * lane + 3u]));
      }
      bvh[levelStart(L, at) + j] = next;
    }
    // The slot this lane is about to fill is still being read by another lane above, hence two barriers.
    workgroupBarrier();
    if (lane < count) { box[lane] = next; }
    workgroupBarrier();
  }
}

@compute @workgroup_size(64)
fn fromLeaves(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let first = group.x * 256u + lane * 4u;
  next = emptyBox();
  for (var k = 0u; k < 4u; k++) {
    if (first + k < params.bvhLeafCount) {
      let b = leafBox(first + k);
      bvh[first + k] = b;
      next = join(next, b);
    }
  }
  fold(group.x, lane, 1u);
}

@compute @workgroup_size(64)
fn fromNodes(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let L = params.bvhLeafCount;
  let first = group.x * 256u + lane * 4u;
  next = emptyBox();
  for (var k = 0u; k < 4u; k++) {
    if (first + k < (L >> (2u * input.level))) { next = join(next, bvh[levelStart(L, input.level) + first + k]); }
  }
  fold(group.x, lane, input.level + 1u);
}
