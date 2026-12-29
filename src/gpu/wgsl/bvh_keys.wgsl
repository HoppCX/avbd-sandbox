// Sort key per collider: 2 bits size class, 30 bits Morton code of the box centre.
//
// Size class. A leaf looks for partners among the leaves behind it (pairs_traverse.wgsl). A 100 m floor sorted into the middle of 100,000
// small boxes would have to walk past half of them in one invocation while its whole workgroup waits. Colliders much larger than
// the typical one are therefore sorted behind all others: the many find the few. The price is a dozen extra node tests per small leaf,
// for the path down the right edge of the tree; tests/gpu/bvh.test.ts measures both.
//
// Morton code. Bits are not dealt x, y, z in turn: each bit halves the axis along which the cell is currently longest ("extended
// Morton codes"). A flat city gets nearly all bits in x and z, a chimney in y, and cells stay close to cubes in both.
#import "types"
#import "bvh_stats"

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> region: Region;
@group(0) @binding(2) var<storage, read> aabbs: array<Aabb>;
@group(0) @binding(3) var<storage, read_write> keys: array<u32>;
@group(0) @binding(4) var<storage, read_write> leaves: array<u32>;

/// Maps a coordinate into (0, 1). The region covers the middle three quarters linearly; the rest of space, out to
/// infinity, is compressed into the outer eighths, so that outliers keep their order instead of collapsing onto a wall.
fn unitCoordinate(c: vec3f) -> vec3f {
  let x = (c - region.center) / max(region.half, vec3f(1e-9));
  let beyond = max(abs(x) - 1.0, vec3f(0.0));
  let u = 0.75 * min(abs(x), vec3f(1.0)) + 0.25 * beyond / (1.0 + beyond);
  return clamp(0.5 + 0.5 * sign(x) * u, vec3f(0.0), vec3f(0.9999999));
}

fn mortonCode(c: vec3f) -> u32 {
  var u = unitCoordinate(c);
  var cell = region.half;
  var code = 0u;
  for (var bit = 0u; bit < 30u; bit++) {
    var axis = select(1u, 0u, cell.x >= cell.y);
    if (cell.z > cell[axis]) { axis = 2u; }
    cell[axis] *= 0.5;
    // Doubling and subtracting one are exact in f32, so no bit of the coordinate is lost.
    let t = u[axis] * 2.0;
    let high = t >= 1.0;
    u[axis] = select(t, t - 1.0, high);
    code = (code << 1u) | select(0u, 1u, high);
  }
  return code;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= params.colliderCount) { return; }
  let box = aabbs[i];
  leaves[i] = i;
  keys[i] = 0xffffffffu;   // disabled colliders go last, next to the padding
  if (box.lo.x > box.hi.x) { return; }
  let size = box.hi.xyz - box.lo.xyz;
  let excess = log2(max(max(size.x, max(size.y, size.z)), 1e-6)) - region.logSize;
  // Class 0: up to 4 times the typical (geometric mean) size, 1: up to 16, 2: up to 64, 3: beyond.
  let sizeClass = u32(clamp(floor(0.5 * excess), 0.0, 3.0));
  keys[i] = (sizeClass << 30u) | mortonCode(0.5 * (box.lo.xyz + box.hi.xyz));
}
