// Depth prepass that also records what each pixel shows (KEY_* in trace_drawn.wgsl). The positions come from the same code as in
// the ordinary prepass, so the lit pass finds equal depths after either.
#import "render/instance"

struct Tagged { @builtin(position) @invariant clip: vec4f, @location(0) @interpolate(flat) key: u32 }

@vertex fn boxTagged(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Tagged {
  let i = instanceOf(iid);
  let inst = insts[i];
  return Tagged(project(inst, boxLocal(vid, inst, frame.viewers[slot.view]).p), i + 2u);
}
@vertex fn meshTagged(@location(0) v: vec4f, @builtin(instance_index) iid: u32) -> Tagged {
  let i = instanceOf(iid);
  let inst = insts[i];
  return Tagged(project(inst, meshLocal(v, inst).p), i + 2u);
}
@fragment fn tag(t: Tagged) -> @location(0) vec2u { return vec2u(t.key & 0xffffu, t.key >> 16u); }
