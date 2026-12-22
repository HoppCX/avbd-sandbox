// Turns the length of the ray queue into an indirect dispatch.
struct QueueInfo { groups: vec3u, count: u32 }
@group(0) @binding(0) var<storage, read_write> queueInfo: QueueInfo;

@compute @workgroup_size(1)
fn main() {
  // A dimension is limited to 65,535 groups, which a large screen can exceed. trace_rays.wgsl knows the row length.
  let groups = (queueInfo.count + 63u) / 64u;
  queueInfo.groups = vec3u(min(groups, 4096u), (groups + 4095u) / 4096u, 1u);
}
