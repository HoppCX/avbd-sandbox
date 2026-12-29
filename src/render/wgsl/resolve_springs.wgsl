// Springs, ropes and rods become instances too, stored after the visuals: capsules between the two anchors, or a helix for
// soft springs whose proportions suit one. They then share culling, shadows and shading with everything else.
#import "render/common"
#import "render/reveal"
#import "render/palette"

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> springs: array<Spring>;
@group(0) @binding(2) var<storage, read> materials: array<MaterialData>;
@group(0) @binding(3) var<storage, read> posesPrev: array<Pose>;
@group(0) @binding(4) var<storage, read> posesCurr: array<Pose>;
@group(0) @binding(5) var<storage, read> bodies: array<Body>;
@group(0) @binding(6) var<storage, read_write> insts: array<Inst>;
@group(0) @binding(7) var<uniform> palette: array<vec4f, 51>;

const COIL_TURNS: f32 = 14.0;

/// Shortest rotation taking +Y to the unit vector d.
fn fromUp(d: vec3f) -> vec4f {
  if (d.y < -0.9999) { return vec4f(1.0, 0.0, 0.0, 0.0); }
  return normalize(vec4f(d.z, 0.0, -d.x, 1.0 + d.y));
}

/// An end follows its body while that arrives. On a fixed body, which may be thin air, it comes by itself. w = size.
fn anchorAt(body: u32, centre: vec3f, arm: vec3f) -> vec4f {
  let fixed_ = (bodies[body].flags & BF_DYNAMIC) == 0u;
  let home = select(centre, centre + arm, fixed_);
  let a = arrivalAt(home, hash11(body * 13u + 3u));
  return vec4f(liftedBy(home, a) + select(arm * a.size, vec3f(0.0), fixed_), a.size);
}

/// Colour in the modes that show data: tension in weights of the lighter body it holds, and how far a rope or rod is from its length.
fn dataColor(s: Spring) -> vec3f {
  let mode = s.flags & 0xffu;
  if (frame.colorMode == MODE_LOAD) {
    let masses = vec2f(bodies[s.bodyA].x0p.w, bodies[s.bodyB].x0p.w);
    let moves = vec2<bool>((bodies[s.bodyA].flags & BF_DYNAMIC) != 0u, (bodies[s.bodyB].flags & BF_DYNAMIC) != 0u);
    let held = select(vec2f(1e30), masses, moves);
    return rampColor(MODE_LOAD, rampPosition(MODE_LOAD, vec4f(0.0, abs(s.load) / max(min(held.x, held.y) * 9.81, 1e-6), 0.0, 0.0)));
  }
  if (frame.colorMode == MODE_ERROR && (mode == SF_ROPE || mode == SF_ROD)) {
    return rampColor(MODE_ERROR, rampPosition(MODE_ERROR, vec4f(0.0, 0.0, 0.0, select(max(s.c0, 0.0), abs(s.c0), mode == SF_ROD))));
  }
  return neutralColor();
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= frame.springCount) { return; }
  let at = frame.visualCount + id.x;
  let s = springs[id.x];
  let hidden = s.radius <= 0.0 || (s.flags & SF_BROKEN) != 0u || ((bodies[s.bodyA].flags | bodies[s.bodyB].flags) & BF_DEAD) != 0u;
  if (hidden) { insts[at].bound = -1.0; return; }
  let a = blendPose(posesPrev[s.bodyA], posesCurr[s.bodyA], frame.alpha);
  let b = blendPose(posesPrev[s.bodyB], posesCurr[s.bodyB], frame.alpha);
  let ra = qrot(a.q, s.rA);
  let rb = qrot(b.q, s.rB);
  var pa = a.p.xyz + ra;
  var pb = b.p.xyz + rb;
  var size = 1.0;
  if (revealing()) {
    let endA = anchorAt(s.bodyA, a.p.xyz, ra);
    let endB = anchorAt(s.bodyB, b.p.xyz, rb);
    pa = endA.xyz;
    pb = endB.xyz;
    size = min(endA.w, endB.w);
    if (size <= 0.0) { insts[at].bound = -1.0; return; }
  }
  let depth = max(dot(0.5 * (pa + pb) - frame.eye.xyz, frame.forward.xyz), frame.eye.w);
  let widest = 0.5 * depth / frame.right.w;   // half a pixel
  let wide = min(s.radius / widest, 1.0);
  let radius = max(s.radius, widest) * size;
  let d = pb - pa;
  let len = max(length(d), 1e-6);
  let pitch = s.rest / COIL_TURNS;
  let coil = (s.flags & 0xffu) == SF_SPRING && pitch > 2.4 * s.radius && pitch < 12.0 * s.radius;

  var out: Inst;
  out.p = 0.5 * (pa + pb);
  out.q = fromUp(d / len);
  out.dims = vec4f(radius, 0.5 * len, select(0.0, 3.2 * s.radius * size, coil), hash11(id.x));
  out.bound = 0.5 * len + select(1.0, 4.2, coil) * radius;
  let m = materials[s.material];
  let plain = frame.colorMode == MODE_MATERIAL;
  var color = m.color;
  if (!plain) { color = dataColor(s); }
  out.rg = pack2x16float(color.rg);
  out.be = pack2x16float(vec2f(color.b, select(0.0, m.emissive, plain)));
  out.surf = (u32(saturate(m.roughness) * 255.0) << 24u) | (u32(select(0.0, saturate(m.metalness), plain) * 255.0) << 16u) | select(0u, (THIN + u32(wide * 127.0)) << 8u, wide < 1.0)
    | select(MESH_CAPSULE, MESH_COIL, coil);
  out.body = NONE;
  insts[at] = out;
}
