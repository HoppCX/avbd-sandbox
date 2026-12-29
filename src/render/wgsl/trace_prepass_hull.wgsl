// The tagged prepass for hulls.
#import "render/trace_prepass"
#import "render/instance_hull"

@vertex fn hullTagged(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Tagged {
  let i = instanceOf(iid);
  let inst = insts[i];
  return Tagged(project(inst, hullLocal(vid, inst).p), i + 2u);
}
