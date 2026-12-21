// Merges the per-workgroup records and picks the region the Morton grid should resolve. Also resets the pair counters.
#import "types"
#import "bvh_stats"

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> records: array<Stats>;
@group(0) @binding(2) var<storage, read_write> region: Region;
@group(0) @binding(3) var<storage, read_write> counters: array<atomic<u32>, 16>;

/// The region reaches this many standard deviations from the mean, or to the outermost centre if that is closer. A uniform
/// distribution ends at 1.73, so ordinary scenes are never cut; one body that fell off the world no longer costs the rest its grid.
const SPREAD: f32 = 3.0;

var<workgroup> part: array<Stats, 256>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_index) lane: u32) {
  let count = (params.colliderCount + 63u) / 64u;
  var sum = emptyStats();
  for (var i = lane; i < count; i += 256u) { sum = mergeStats(sum, records[i]); }
  part[lane] = sum;
  workgroupBarrier();
  if (lane < 16u) {
    var row = part[lane * 16u];
    for (var k = 1u; k < 16u; k++) { row = mergeStats(row, part[lane * 16u + k]); }
    part[lane * 16u] = row;
  }
  workgroupBarrier();
  if (lane != 0u) { return; }

  sum = part[0];
  for (var k = 1u; k < 16u; k++) { sum = mergeStats(sum, part[k * 16u]); }
  region = Region(vec3f(0.0), 0.0, vec3f(0.0), 0.0);
  if (sum.count > 0.0) {
    let reach = SPREAD * sqrt(sum.m2 / sum.count);
    let lo = max(sum.lo, sum.mean - reach);
    let hi = min(sum.hi, sum.mean + reach);
    region = Region(0.5 * (lo + hi), sum.logSize, max(0.5 * (hi - lo), vec3f(0.0)), 0.0);
  }
  atomicStore(&counters[CNT_PAIRS_BOX], 0u);
  atomicStore(&counters[CNT_PAIRS_OTHER], 0u);
  atomicStore(&counters[CNT_PAIRS_DROPPED], 0u);
}
