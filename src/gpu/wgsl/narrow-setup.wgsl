#import "types"
#import "manifold-hash"
// Bookkeeping before and after the contact kernels: manifold counters, and item counts turned into indirect dispatches.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> counters: array<atomic<u32>, 16>;
@group(0) @binding(2) var<storage, read_write> indirect: array<vec4u, 40>;

const GROUP: u32 = 64u;

fn writeArgs(slot: u32, count: u32) {
  indirect[slot] = vec4u(min((count + GROUP - 1u) / GROUP, 65535u), 1u, 1u, count);
}

/// What the last substep counted becomes "previous", and counting starts over.
@compute @workgroup_size(1)
fn begin() {
  let last = min(atomicLoad(&counters[CNT_MANIFOLDS]), params.manifoldCapacity);
  atomicStore(&counters[CNT_PREV_MANIFOLDS], last);
  atomicStore(&counters[CNT_MANIFOLDS], 0u);
  atomicStore(&counters[CNT_CONTACTS], 0u);
  atomicStore(&counters[CNT_MANIFOLDS_DROPPED], 0u);
  writeArgs(IA_PREV_MANIFOLDS, last);
  writeArgs(IA_HASH, (hashMaskFor(last, params.hashMask) + 4u) / 4u);
  writeArgs(IA_PAIRS_BOX, min(atomicLoad(&counters[CNT_PAIRS_BOX]), params.pairCapacity));
  writeArgs(IA_PAIRS_OTHER, min(atomicLoad(&counters[CNT_PAIRS_OTHER]), params.pairCapacity));
}

/// The contact kernels count past the capacity when the buffer is full; later passes must see what was really stored.
@compute @workgroup_size(1)
fn finish() {
  let stored = min(atomicLoad(&counters[CNT_MANIFOLDS]), params.manifoldCapacity);
  atomicStore(&counters[CNT_MANIFOLDS], stored);
  writeArgs(IA_MANIFOLDS, stored);
}
