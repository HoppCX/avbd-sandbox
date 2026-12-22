// Turns the length of the ray queue into an indirect dispatch, and the number of requests into next frame's chances.
#import "render/trace_frame"
#import "render/trace_queue"
@group(0) @binding(0) var<uniform> trace: Trace;
@group(0) @binding(1) var<storage, read_write> queueInfo: QueueInfo;

@compute @workgroup_size(1)
fn main() {
  // A dimension is limited to 65,535 groups, which a large screen can exceed. trace_rays.wgsl knows the row length.
  let groups = (queueInfo.count + 63u) / 64u;
  queueInfo.groups = vec3u(min(groups, 4096u), (groups + 4095u) / 4096u, 1u);
  queueInfo.share = min(1.0, trace.budget / max(f32(queueInfo.wanted), 1.0));
}
