#import "types"
// The number of pairs that were stored, as an indirect dispatch for workgroups of 64.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> counters: array<atomic<u32>, 16>;
@group(0) @binding(2) var<storage, read_write> indirect: array<vec4u, 40>;

@compute @workgroup_size(1)
fn main() {
  let wanted = atomicLoad(&counters[CNT_PAIRS_MESH]);
  let stored = min(wanted, params.meshPairCapacity);
  atomicStore(&counters[CNT_PAIRS_MESH], stored);
  atomicStore(&counters[CNT_MESH_DROPPED], wanted - stored);
  indirect[IA_PAIRS_MESH] = vec4u(min((stored + 63u) / 64u, 65535u), 1u, 1u, stored);
}
