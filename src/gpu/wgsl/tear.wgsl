#import "types"
#import "break_log"
// Which of the overloaded threads of a cloth break. The whole of a line under tension reaches its strength within one step, and would fall to pieces. So a thread
// waits as long as another one near it in the same line has still more to hold, and rips when the first break has not relieved it. Its force is
// limited meanwhile. Runs after the last dual update, only in scenes with cloth that can tear. `over` does not change here, so the order does not matter.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> springs: array<Spring>;
@group(0) @binding(2) var<storage, read_write> breaks: array<atomic<u32>>;

/// Has none of the next threads that hang on this one by `first` more to hold?
fn leads(i: u32, over: f32, first: u32) -> bool {
  var before = i;
  var at = first;
  for (var n = 0u; n < $LINEu && at != NONE; n++) {
    let other = springs[at].over;
    if (other == 0.0) { break; }
    if (other > over || (other == over && at < i)) { return false; }
    let next = select(springs[at].pairA, springs[at].pairB, springs[at].pairA == before);
    before = at;
    at = next;
  }
  return true;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.springCount) { return; }
  let over = springs[i].over;
  if (over <= 1.0 || (springs[i].flags & (SF_THREAD | SF_BROKEN)) != SF_THREAD) { return; }
  if (!leads(i, over, springs[i].pairA) || !leads(i, over, springs[i].pairB)) { return; }
  springs[i].flags |= SF_BROKEN;
  springs[i].load = 0.0;
  logBreak(LOG_SPRING | i);
}
