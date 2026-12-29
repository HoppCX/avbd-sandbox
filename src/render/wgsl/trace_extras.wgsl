// Collects everything on screen that the physics tree does not describe: visuals that differ from their colliders, decorations,
// springs, cloth and the skins of soft bodies. They are sorted along a Morton curve and get a tree of their own.
//
// Any order gives correct pictures, because the boxes are refitted in every frame; a good order only makes rays faster. Meshes
// keep their neighbours while they move, so sorting again now and then is enough.
#import "render/trace_drawn"
#import "bvh_tree"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
@group(0) @binding(2) var<storage, read> boxes: array<Aabb>;
@group(0) @binding(3) var<storage, read> claimed: array<u32>;
@group(0) @binding(4) var<storage, read> bounds: Aabb;                       // root of the tree as it was in the previous frame
@group(0) @binding(5) var<storage, read_write> order: array<u32>;
@group(0) @binding(6) var<storage, read_write> keys: array<u32>;
@group(0) @binding(7) var<storage, read_write> looseCount: atomic<u32>;

fn spread(v: u32) -> u32 {
  var x = v & 0x3ffu;
  x = (x | (x << 16u)) & 0x030000ffu;
  x = (x | (x << 8u)) & 0x0300f00fu;
  x = (x | (x << 4u)) & 0x030c30c3u;
  return (x | (x << 2u)) & 0x09249249u;
}

fn put(slot: u32, source: u32) {
  let box = boxes[source];
  order[slot] = source;
  keys[slot] = 0xffffffffu;
  if (box.lo.x > box.hi.x) { return; }
  // Before there is a tree to take the bounds from, the surroundings of whatever the camera looks at will do.
  var middle = frame.focusPoint.xyz;
  var half = vec3f(4.0 * frame.forward.w);
  if (bounds.lo.x < bounds.hi.x) {
    middle = 0.5 * (bounds.lo.xyz + bounds.hi.xyz);
    half = 0.5 * (bounds.hi.xyz - bounds.lo.xyz);
  }
  // One scale for all axes keeps the cells cubes.
  let unit = (0.5 * (box.lo.xyz + box.hi.xyz) - middle) / max(half.x, max(half.y, max(half.z, 1e-6)));
  let cell = vec3u(saturate(unit * 0.5 + 0.5) * 1023.0);
  keys[slot] = spread(cell.x) | (spread(cell.y) << 1u) | (spread(cell.z) << 2u);
}

/// Springs and triangles have fixed slots. The rest start out empty.
@compute @workgroup_size(64)
fn fixed(@builtin(global_invocation_id) id: vec3u) {
  let slot = id.x;
  if (slot >= trace.extraItems) { return; }
  var source = trace.empty;
  if (slot < frame.springCount) { source = trace.springBase + slot; }
  else if (slot < trace.fixedItems) { source = trace.triangleBase + slot - frame.springCount; }
  put(slot, source);
}

/// Visuals that no leaf of the physics tree took in this frame.
@compute @workgroup_size(64)
fn loose(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= frame.visualCount || claimed[i] == trace.frameIndex) { return; }
  let box = boxes[i];
  if (box.lo.x > box.hi.x) { return; }
  let slot = trace.fixedItems + atomicAdd(&looseCount, 1u);
  if (slot < trace.extraItems) { put(slot, i); }
}
