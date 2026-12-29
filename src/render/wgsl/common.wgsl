#import "types"
#import "math"
#import "render/frame"

const VIEW_CAMERA: u32 = 0u;
const VIEW_CASCADE0: u32 = 1u;
const VIEW_HIGHLIGHT: u32 = 4u;
const VIEWS: u32 = 5u;
const CASCADES: u32 = 3u;

const FF_SHADOWS: u32 = 1u;
const FF_AO: u32 = 2u;
const FF_GROUND: u32 = 4u;
const FF_OUTLINE: u32 = 8u;
const FF_BLOOM: u32 = 16u;
const FF_BOUNCE: u32 = 32u;

const MESH_BOX: u32 = 0u;
const MESH_SPHERE: u32 = 1u;
const MESH_CAPSULE: u32 = 2u;
const MESH_CYLINDER: u32 = 4u;
const MESH_TORUS: u32 = 5u;
const MESH_COIL: u32 = 6u;
const MESH_HULL: u32 = 7u;

const THIN: u32 = 128u;

const PI: f32 = 3.14159265;

/// One drawable thing this frame, already interpolated and coloured. Written by resolve.wgsl, read by every later stage.
struct Inst {
  p: vec3f,
  bound: f32,        // bounding radius about p; negative = nothing to draw
  q: vec4f,
  dims: vec4f,       // see shapes in geometry.ts; hull: 4 * record + class, bounding radius, scale; w = per-instance random number 0..1
  rg: u32,           // linear colour, half floats
  be: u32,           // blue, emissive
  surf: u32,         // roughness, metalness, pattern, shape (8 bits each); pattern THIN + 0..127: width of a wire in pixels, for wires below one
  body: u32,
}

/// What the lit pass writes instead of radiance: values about as far apart as they look. The four samples of an edge pixel are averaged by the
/// hardware as they are, so in this form an edge between bright and dark gets even steps. Whoever reads the scene texture turns them back.
fn toPicture(c: vec3f) -> vec3f { return sqrt(max(c, vec3f(0.0)) / (1.0 + max(c.r, max(c.g, c.b)))); }
fn fromPicture(p: vec3f) -> vec3f {
  let c = p * p;
  return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-3);
}

struct Draw {
  indexCount: u32, instanceCount: u32, firstIndex: u32, baseVertex: u32, firstInstance: u32,
  base: u32,         // start of this draw's instance indices in the list
  _p0: u32, _p1: u32,
}

struct MaterialData { color: vec3f, roughness: f32, metalness: f32, emissive: f32, pattern: u32, sheer: f32 }

/// World point seen at a normalised device position and view depth.
fn worldAt(ndc: vec2f, depth: f32) -> vec3f {
  return frame.eye.xyz + (frame.forward.xyz + ndc.x * frame.right.xyz + ndc.y * frame.up.xyz) * depth;
}
fn pixelNdc(pixel: vec2f) -> vec2f {
  let uv = pixel * frame.viewport.zw;
  return vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
}
/// Whether a point seen under this normal lies on the ground, which is drawn by ground.wgsl and gets its share of light in another form.
fn onGround(p: vec3f, n: vec3f, depth: f32) -> bool {
  return (frame.flags & FF_GROUND) != 0u && n.y > 0.99 && abs(p.y - frame.ground.w) < 2e-3 * depth;
}
/// Whether a column of the picture belongs to the part that is being worked on. It is all of them, unless two worlds share the picture.
fn inRegion(x: i32) -> bool { return f32(x) >= frame.region.x && f32(x) < frame.region.y; }
/// Reversed infinite projection: depth = near / viewDepth. The empty background reads as a very large number.
fn viewDepth(z: f32) -> f32 { return frame.eye.w / max(z, 1e-9); }

/// A direction to about three degrees in the eleven bits a half float can hold exactly. Never zero.
fn normalCode(n: vec3f) -> f32 {
  let flat = n.xy / max(abs(n.x) + abs(n.y) + abs(n.z), 1e-6);
  let o = select(flat, (1.0 - abs(flat.yx)) * select(vec2f(-1.0), vec2f(1.0), flat >= vec2f(0.0)), n.z < 0.0);
  return 1.0 + dot(round((o * 0.5 + 0.5) * 31.0), vec2f(1.0, 32.0));
}
fn normalOfCode(packed: f32) -> vec3f {
  let code = u32(packed) - 1u;
  let o = vec2f(f32(code & 31u), f32(code >> 5u)) * (2.0 / 31.0) - 1.0;
  let z = 1.0 - abs(o.x) - abs(o.y);
  let fold = max(-z, 0.0);
  return normalize(vec3f(o - select(vec2f(-fold), vec2f(fold), o >= vec2f(0.0)), z));
}

fn hash11(n: u32) -> f32 {
  var x = n * 0x9e3779b9u;
  x = (x ^ (x >> 16u)) * 0x85ebca6bu;
  x = (x ^ (x >> 13u)) * 0xc2b2ae35u;
  return f32((x ^ (x >> 16u)) >> 8u) / 16777216.0;
}

/// Interpolated pose. Quaternions are blended along the shorter arc and renormalised.
fn blendPose(a: Pose, b: Pose, t: f32) -> Pose {
  let q = mix(a.q, select(b.q, -b.q, dot(a.q, b.q) < 0.0), t);
  return Pose(vec4f(mix(a.p.xyz, b.p.xyz, t), 0.0), q / max(length(q), 1e-9));
}
