// Instanced geometry. The same vertex code serves the depth prepass, the shadow maps, the outline mask and the lit pass, so
// all of them agree on every position and the lit pass can test for equal depth.
#import "render/common"

struct DrawSlot { draw: u32, view: u32, _p0: u32, _p1: u32 }

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> insts: array<Inst>;
@group(0) @binding(2) var<storage, read> list: array<u32>;
@group(0) @binding(3) var<storage, read> draws: array<Draw>;
@group(1) @binding(0) var<uniform> slot: DrawSlot;

const COIL_TURNS: f32 = 14.0;

struct Local { p: vec3f, n: vec3f }

/// Boxes: only the three faces turned to the viewer, picked by the sign of the viewer's local position. Six triangles
/// instead of twelve; the mirrored winding does not matter because box pipelines do not cull.
fn boxLocal(vid: u32, inst: Inst, viewer: vec4f) -> Local {
  let axis = vid / 4u;
  let toViewer = qrotInv(inst.q, viewer.xyz - inst.p * viewer.w);
  var s: vec3f;
  s[axis] = select(-1.0, 1.0, toViewer[axis] >= 0.0);
  let n = s;
  s[(axis + 1u) % 3u] = select(-1.0, 1.0, (vid & 1u) != 0u);
  s[(axis + 2u) % 3u] = select(-1.0, 1.0, (vid & 2u) != 0u);
  return Local(s * inst.dims.xyz, n);
}

/// Everything else, from the parameter vertices described in geometry.ts.
fn meshLocal(v: vec4f, inst: Inst) -> Local {
  let d = inst.dims;
  switch inst.surf & 255u {
    case MESH_SPHERE: { return Local(v.xyz * d.x, v.xyz); }
    case MESH_CAPSULE: { return Local(v.xyz * d.x + vec3f(0.0, v.w * d.y, 0.0), v.xyz); }
    case MESH_CYLINDER: { return Local(v.xyz * d.xyx, select(vec3f(v.x, 0.0, v.z), vec3f(0.0, v.y, 0.0), v.w > 0.5)); }
    case MESH_TORUS: {
      let r = d.x + d.y * v.z;
      return Local(vec3f(v.x * r, d.y * v.w, v.y * r), vec3f(v.x * v.z, v.w, v.y * v.z));
    }
    default: {
      // Helix whose ends curl into the axis, so the wire meets its anchors. The wire keeps its thickness however far it stretches.
      let a = v.x * COIL_TURNS * 2.0 * PI;
      let r = d.z * smoothstep(0.0, 0.05, v.x) * (1.0 - smoothstep(0.95, 1.0, v.x));
      let out = vec3f(cos(a), 0.0, sin(a));
      let tangent = normalize(vec3f(-out.z * r * COIL_TURNS * 2.0 * PI, 2.0 * d.y, out.x * r * COIL_TURNS * 2.0 * PI));
      let n = out * v.y + cross(tangent, out) * v.z;
      return Local(out * r + vec3f(0.0, (2.0 * v.x - 1.0) * d.y, 0.0) + n * d.x * v.w, n);
    }
  }
}

fn project(inst: Inst, p: vec3f) -> vec4f {
  return frame.views[slot.view] * vec4f(inst.p + qrot(inst.q, p), 1.0);
}

fn instanceOf(iid: u32) -> u32 { return list[draws[slot.draw].base + iid]; }

@vertex fn boxDepth(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> @builtin(position) @invariant vec4f {
  let inst = insts[instanceOf(iid)];
  return project(inst, boxLocal(vid, inst, frame.viewers[slot.view]).p);
}

@vertex fn meshDepth(@location(0) v: vec4f, @builtin(instance_index) iid: u32) -> @builtin(position) @invariant vec4f {
  let inst = insts[instanceOf(iid)];
  return project(inst, meshLocal(v, inst).p);
}

@fragment fn mask() -> @location(0) vec4f { return vec4f(1.0); }
