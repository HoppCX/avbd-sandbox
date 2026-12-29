// Up to 1024 pairs: the whole 32-bit sort in one workgroup, in place.
#import "sort_local"

struct Pass { count: u32, shift: u32, blocks: u32, _p: u32 }

@group(0) @binding(0) var<uniform> job: Pass;
@group(0) @binding(1) var<storage, read_write> keys: array<u32>;
@group(0) @binding(2) var<storage, read_write> values: array<u32>;

@compute @workgroup_size(LANES)
fn main(@builtin(local_invocation_index) lane: u32) {
  for (var k = 0u; k < 4u; k++) {
    let i = lane * 4u + k;
    // Padding has the largest key and starts behind every real element, so a stable sort leaves it at the end.
    wKey[i] = 0xffffffffu;
    if (i < job.count) {
      wKey[i] = keys[i];
      wTag[i] = values[i];
    }
  }
  workgroupBarrier();
  for (var shift = 0u; shift < 32u; shift += 2u) { split(lane, shift); }
  for (var k = 0u; k < 4u; k++) {
    let i = lane * 4u + k;
    if (i < job.count) {
      keys[i] = wKey[i];
      values[i] = wTag[i];
    }
  }
}
