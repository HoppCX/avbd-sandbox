// Up-sweep of the prefix sum: one total per block of 1024 words.

struct Range { offset: u32, count: u32 }

@group(0) @binding(0) var<uniform> range: Range;
@group(0) @binding(1) var<storage, read> source: array<u32>;
@group(0) @binding(2) var<storage, read_write> totals: array<u32>;

var<workgroup> part: array<u32, 256>;

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  var sum = 0u;
  for (var k = 0u; k < 4u; k++) {
    let i = group.x * 1024u + lane * 4u + k;
    if (i < range.count) { sum += source[range.offset + i]; }
  }
  part[lane] = sum;
  workgroupBarrier();

  // 256 -> 16 -> 1. Lane l < 16 owns part[16 l ..], and only part[16 l] is written, so nobody reads what another lane writes.
  if (lane < 16u) {
    var row = part[lane * 16u];
    for (var k = 1u; k < 16u; k++) { row += part[lane * 16u + k]; }
    part[lane * 16u] = row;
  }
  workgroupBarrier();
  if (lane == 0u) {
    var total = 0u;
    for (var k = 0u; k < 16u; k++) { total += part[k * 16u]; }
    totals[group.x] = total;
  }
}
