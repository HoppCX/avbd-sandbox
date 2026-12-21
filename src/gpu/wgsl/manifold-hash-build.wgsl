#import "types"
#import "manifold-hash"
// Rebuilds the table of last step's manifolds: clear, then insert with atomic open addressing. The table holds at least twice
// as many slots as there are manifolds, so probe sequences stay short.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> previous: array<Manifold>;
@group(0) @binding(2) var<storage, read_write> table: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> counters: array<atomic<u32>, 16>;

@compute @workgroup_size(64)
fn clear(@builtin(global_invocation_id) id: vec3u) {
  // Four slots per invocation keeps 2^24 slots within the limit of 65535 workgroups.
  for (var i = 0u; i < 4u; i++) {
    let slot = id.x * 4u + i;
    if (slot <= params.hashMask) { atomicStore(&table[slot], 0u); }
  }
}

@compute @workgroup_size(64)
fn insert(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  if (index >= atomicLoad(&counters[CNT_PREV_MANIFOLDS])) { return; }
  var slot = manifoldKey(previous[index].colliderA, previous[index].colliderB) & params.hashMask;
  var probes = 0u;
  while (probes <= params.hashMask) {
    let claim = atomicCompareExchangeWeak(&table[slot], 0u, index + 1u);
    if (claim.exchanged) { return; }
    // A weak exchange may fail although the slot was empty. Then the same slot is tried again.
    if (claim.old_value != 0u) {
      slot = (slot + 1u) & params.hashMask;
      probes++;
    }
  }
}
