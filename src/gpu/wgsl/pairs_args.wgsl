// Turns the pair counters into indirect dispatches for the narrowphase and the ticket counter into the number of dropped pairs.
#import "types"

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> counters: array<u32, 16>;
@group(0) @binding(2) var<storage, read_write> args: array<vec4u>;

fn dispatchFor(items: u32) -> vec4u {
  return vec4u(min((items + $PAIR_WORKGROUP - 1u) / $PAIR_WORKGROUP, 65535u), 1u, 1u, items);
}

@compute @workgroup_size(1)
fn main() {
  counters[CNT_PAIRS_DROPPED] = max(counters[CNT_PAIRS_DROPPED], params.pairCapacity) - params.pairCapacity;
  args[IA_PAIRS_BOX] = dispatchFor(counters[CNT_PAIRS_BOX]);
  args[IA_PAIRS_OTHER] = dispatchFor(counters[CNT_PAIRS_OTHER]);
}
