// Copies this frame's instances (visuals and springs) into the records that rays test.
#import "render/trace_drawn"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
#import "render/trace_boxes"
@group(0) @binding(5) var<storage, read> insts: array<Inst>;
@group(0) @binding(6) var<storage, read> hulls: array<vec4f>;
#import "render/hull_record"

fn hullExtent(d: Drawn) -> Extent {
  let h = hullRecord(d.c.x);
  let r = qmat(rotationOf(d));
  var e = Extent(vec3f(FAR), vec3f(-FAR));
  for (var i = 0u; i < h.vertexCount; i++) {
    let p = d.a + r * (hulls[h.vertices + i].xyz * d.c.z);
    e = Extent(min(e.lo, p), max(e.hi, p));
  }
  return e;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= frame.visualCount + frame.springCount) { return; }
  // Springs have places of their own: in the instance buffer they move up whenever a body is added.
  let source = select(i, trace.springBase + i - frame.visualCount, i >= frame.visualCount);
  let inst = insts[i];
  let kind = select(inst.surf & 255u, KIND_NONE, inst.bound < 0.0);
  place(source, Drawn(inst.p, kind, inst.q.xyz, bitcast<u32>(inst.q.w), inst.dims.xyz, 0u));
}

/// The record that stands for "nothing".
@compute @workgroup_size(1)
fn clear() { place(trace.empty, Drawn(vec3f(0.0), KIND_NONE, vec3f(0.0), 0u, vec3f(0.0), 0u)); }
