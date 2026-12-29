// Turns VisualInstance + poses + materials into Inst records: interpolation, colour mode and tint happen once per frame
// here instead of once per vertex in five geometry passes.
#import "render/common"
#import "render/visual"

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> palette: array<vec4f, 51>;
@group(0) @binding(2) var<storage, read> visuals: array<VisualInstance>;
@group(0) @binding(3) var<storage, read> materials: array<MaterialData>;
@group(0) @binding(4) var<storage, read> posesPrev: array<Pose>;
@group(0) @binding(5) var<storage, read> posesCurr: array<Pose>;
@group(0) @binding(6) var<storage, read> bodies: array<Body>;
@group(0) @binding(7) var<storage, read> bodyInfo: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> insts: array<Inst>;

#import "render/palette"
#import "render/reveal"

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= frame.visualCount) { return; }
  let v = visuals[i];
  let flags = bodies[v.body].flags;
  if (v.shape == NONE || (flags & BF_DEAD) != 0u) { insts[i].bound = -1.0; return; }

  var pose = blendPose(posesPrev[v.body], posesCurr[v.body], frame.alpha);
  let m = materials[v.material];
  let seed = hash11(v.body * 31u + i);
  var at = v.lp.xyz;
  var size = 1.0;
  if (revealing() && v.shape != SHAPE_PLANE) {
    // Pieces of a fixed frame each come to their own place, the parts of a body together.
    let fixed_ = (flags & BF_DYNAMIC) == 0u;
    let home = select(pose.p.xyz, pose.p.xyz + qrot(pose.q, at), fixed_);
    let a = arrivalAt(home, hash11(v.body * 13u + 3u));
    if (a.size <= 0.0) { insts[i].bound = -1.0; return; }
    if (fixed_) { pose.p = vec4f(home, 0.0); at = vec3f(0.0); }
    pose = Pose(vec4f(liftedBy(pose.p.xyz, a), 0.0), qmul(vec4f(0.0, sin(0.5 * a.turn), 0.0, cos(0.5 * a.turn)), pose.q));
    size = a.size;
  }
  let dims = v.dims.xyz * size;
  var out: Inst;
  out.q = qmul(pose.q, v.lq);
  out.p = pose.p.xyz + qrot(pose.q, at * size);
  out.dims = vec4f(dims, seed);
  out.body = v.body;
  var shape = v.shape;
  switch v.shape {
    case SHAPE_BOX: { out.bound = length(dims); }
    case SHAPE_SPHERE: { out.bound = dims.x; }
    case SHAPE_CAPSULE: { out.bound = dims.x + dims.y; }
    case MESH_CYLINDER: { out.bound = length(dims.xy); }
    case MESH_TORUS: { out.bound = dims.x + dims.y; }
    // Where its record lies does not grow with it.
    case SHAPE_HULL: { out.bound = dims.y; out.dims.x = v.dims.x; }
    default: {
      // A plane. The level ground is drawn by ground.wgsl; any other plane becomes a thin, wide slab just below its surface.
      let n = qrot(out.q, vec3f(0.0, 1.0, 0.0));
      if ((frame.flags & FF_GROUND) != 0u && n.y > 0.9999 && abs(out.p.y - frame.ground.w) < 0.01) { insts[i].bound = -1.0; return; }
      shape = MESH_BOX;
      out.dims = vec4f(100.0, 0.05, 100.0, seed);
      out.p -= n * 0.05;
      out.bound = 142.0;
    }
  }

  var color = m.color;
  var pattern = m.pattern;
  var metalness = m.metalness;
  if (frame.colorMode == MODE_MATERIAL) {
    // Hand-mixed pigment: a little spread in value and warmth so that a wall of equal bricks does not look stamped.
    let warm = (hash11(v.body * 17u + 5u) - 0.5) * 0.05;
    color *= (1.0 + (seed - 0.5) * 0.16) * vec3f(1.0 + warm, 1.0, 1.0 - warm);
  } else {
    color = bodyColor(frame.colorMode, bodyInfo[v.body], flags);
    pattern = select(0u, 5u, m.pattern == 5u);   // keep the pattern that shows spin
    metalness = 0.0;                             // a mirror would show the studio instead of the data
  }
  out.rg = pack2x16float(color.rg);
  out.be = pack2x16float(vec2f(color.b, select(0.0, m.emissive, frame.colorMode == MODE_MATERIAL)));
  out.surf = (u32(saturate(m.roughness) * 255.0) << 24u) | (u32(saturate(metalness) * 255.0) << 16u) | (pattern << 8u) | shape;
  insts[i] = out;
}
