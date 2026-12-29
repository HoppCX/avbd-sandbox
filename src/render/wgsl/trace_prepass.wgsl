// Depth prepass that also records what each pixel shows (KEY_* in trace_drawn.wgsl). The positions come from the same code as in
// the ordinary prepass, so the lit pass finds equal depths after either.
#import "render/instance"

/// Chips are too small and too short-lived for a place among the records. They take the light of the ground below them.
fn keyOf(i: u32) -> u32 { return select(1u, i + 2u, i < frame.visualCount + frame.springCount); }

struct Tagged { @builtin(position) @invariant clip: vec4f, @location(0) @interpolate(flat) key: u32 }

@vertex fn boxTagged(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Tagged {
  let i = instanceOf(iid);
  let inst = insts[i];
  return Tagged(project(inst, boxLocal(vid, inst, frame.viewers[slot.view]).p), keyOf(i));
}
@vertex fn meshTagged(@location(0) v: vec4f, @builtin(instance_index) iid: u32) -> Tagged {
  let i = instanceOf(iid);
  let inst = insts[i];
  return Tagged(project(inst, meshLocal(v, inst).p), keyOf(i));
}
@fragment fn tag(t: Tagged) -> @location(0) vec2u { return vec2u(t.key & 0xffffu, t.key >> 16u); }
