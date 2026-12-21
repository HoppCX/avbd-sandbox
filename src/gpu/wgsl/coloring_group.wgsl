#import "types"
// Counting sort of the bodies by colour. Afterwards order[c] .. order[32 + c] is the range of colour c within order[64 ..].

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> order: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read> colors: array<u32>;
@group(0) @binding(3) var<storage, read_write> counters: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> indirect: array<vec4u>;

@compute @workgroup_size(1)
fn ranges() {
  // The colours the scene asks for, before colorLimit cut any off: this is what tells the caller to raise the limit.
  atomicStore(&counters[CNT_COLORS], atomicLoad(&order[32]));
  atomicStore(&counters[CNT_JACOBI], atomicLoad(&order[JACOBI_COLOR]));
  var start = 0u;
  for (var c = 0u; c < MAX_COLORS; c++) {
    let n = atomicLoad(&order[c]);
    atomicStore(&order[c], start);
    atomicStore(&order[32u + c], start);   // becomes the end as `group` advances it
    indirect[IA_COLOR0 + c] = vec4u((n + 63u) / 64u, 1u, 1u, n);
    start += n;
  }
}

var<workgroup> tally: array<atomic<u32>, 32>;
var<workgroup> base: array<u32, 32>;

@compute @workgroup_size(256)
fn group(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) local: u32) {
  let i = gid.x;
  var c = NONE;
  var rank = 0u;
  if (i < params.bodyCount) { c = colors[arrayLength(&colors) / 2u + i]; }
  if (c != NONE) { rank = atomicAdd(&tally[c], 1u); }
  workgroupBarrier();
  // One reservation per colour and workgroup keeps contention low and neighbouring bodies next to each other.
  if (local < 32u) {
    let n = atomicLoad(&tally[local]);
    if (n > 0u) { base[local] = atomicAdd(&order[32u + local], n); }
  }
  workgroupBarrier();
  if (c != NONE) { atomicStore(&order[64u + base[c] + rank], i); }
}
