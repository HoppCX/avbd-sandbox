// Down-sweep of the prefix sum: exclusive scan inside each block of 1024 words, started at the block's carry.

struct Range { offset: u32, count: u32 }

@group(0) @binding(0) var<uniform> range: Range;
@group(0) @binding(1) var<storage, read_write> data: array<u32>;
@group(0) @binding(2) var<storage, read> carry: array<u32>;

var<workgroup> prefix: array<u32, 256>;

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let first = group.x * 1024u + lane * 4u;
  var value: array<u32, 4>;
  var sum = 0u;
  for (var k = 0u; k < 4u; k++) {
    if (first + k < range.count) { value[k] = data[range.offset + first + k]; }
    sum += value[k];
  }
  prefix[lane] = sum;
  workgroupBarrier();

  // Sklansky's inclusive scan. The entry a lane reads has bit s clear and is therefore never written in the same round.
  for (var s = 0u; s < 8u; s++) {
    if (((lane >> s) & 1u) == 1u) { prefix[lane] += prefix[((lane >> s) << s) - 1u]; }
    workgroupBarrier();
  }

  var running = carry[group.x] + prefix[lane] - sum;
  for (var k = 0u; k < 4u; k++) {
    if (first + k < range.count) { data[range.offset + first + k] = running; }
    running += value[k];
  }
}
