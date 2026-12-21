// Digit counts of one block. Column-major (all blocks of digit 0, then digit 1, ...), so that a plain exclusive prefix sum over
// the table yields the first output slot of every (digit, block) pair.

struct Pass { count: u32, shift: u32, blocks: u32, _p: u32 }

@group(0) @binding(0) var<uniform> job: Pass;
@group(0) @binding(1) var<storage, read> keys: array<u32>;
@group(0) @binding(2) var<storage, read_write> table: array<u32>;

var<workgroup> bins: array<atomic<u32>, 256>;

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  for (var k = 0u; k < 4u; k++) {
    let i = group.x * 1024u + lane * 4u + k;
    if (i < job.count) { atomicAdd(&bins[(keys[i] >> job.shift) & 255u], 1u); }
  }
  workgroupBarrier();
  table[lane * job.blocks + group.x] = atomicLoad(&bins[lane]);
}
