#import "types"
// Algorithm 1, lines 22-24, needed only for the Jacobi bucket.
@group(0) @binding(0) var<storage, read_write> poses: array<Pose>;
@group(0) @binding(1) var<storage, read> order: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let at = order[JACOBI_COLOR] + gid.x;
  if (at >= order[32u + JACOBI_COLOR]) { return; }
  let i = order[64u + at];
  poses[i] = poses[arrayLength(&poses) / 2u + i];
}
