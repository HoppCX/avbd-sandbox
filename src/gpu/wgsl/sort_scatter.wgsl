// Moves one block to its place for the current 8-bit digit. The block is first sorted by that digit in workgroup memory: this gives
// every element its stable rank without subgroup operations and turns the scattered writes into runs of consecutive addresses.
#import "sort_local"

struct Pass { count: u32, shift: u32, blocks: u32, _p: u32 }

@group(0) @binding(0) var<uniform> job: Pass;
@group(0) @binding(1) var<storage, read> keysIn: array<u32>;
@group(0) @binding(2) var<storage, read> valuesIn: array<u32>;
@group(0) @binding(3) var<storage, read_write> keysOut: array<u32>;
@group(0) @binding(4) var<storage, read_write> valuesOut: array<u32>;
@group(0) @binding(5) var<storage, read> table: array<u32>;

/// Where each digit's run starts in the sorted block.
var<workgroup> wStart: array<u32, 256>;

@compute @workgroup_size(LANES)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let first = group.x * BLOCK;
  for (var k = 0u; k < 4u; k++) {
    let i = lane * 4u + k;
    wKey[i] = 0xffffffffu;
    if (first + i < job.count) {
      wKey[i] = keysIn[first + i];
      wTag[i] = valuesIn[first + i];
    }
  }
  workgroupBarrier();
  let shift = job.shift;
  for (var bit = 0u; bit < 8u; bit += 2u) { split(lane, shift + bit); }

  for (var k = 0u; k < 4u; k++) {
    let i = lane * 4u + k;
    let digit = (wKey[i] >> shift) & 255u;
    if (i == 0u || ((wKey[max(i, 1u) - 1u] >> shift) & 255u) != digit) { wStart[digit] = i; }
  }
  workgroupBarrier();
  for (var k = 0u; k < 4u; k++) {
    let i = lane * 4u + k;
    if (first + i < job.count) {
      let digit = (wKey[i] >> shift) & 255u;
      let to = table[digit * job.blocks + group.x] + i - wStart[digit];
      keysOut[to] = wKey[i];
      valuesOut[to] = wTag[i];
    }
  }
}
