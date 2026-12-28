// Reads the depth prepass and writes what the screen-space stages need: linear depth and a geometric normal per pixel.
// The normal comes from the depth differences on whichever side of the pixel is flatter, so edges stay clean.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var depth: $DEPTH_TEXTURE;
@group(0) @binding(2) var outDepth: texture_storage_2d<r32float, write>;
@group(0) @binding(3) var outNormal: texture_storage_2d<rgba8snorm, write>;

fn load(at: vec2i) -> f32 {
  return textureLoad(depth, clamp(at, vec2i(0), vec2i(frame.viewport.xy) - 1), 0);
}
fn point(at: vec2i, z: f32) -> vec3f { return worldAt(pixelNdc(vec2f(at) + frame.depthSample.xy), min(viewDepth(z), 6e4)); }

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let at = vec2i(id.xy);
  if (any(at >= vec2i(frame.viewport.xy)) || !inRegion(at.x)) { return; }
  let z = load(at);
  // Clamped so that it survives the half-float copies downstream; nothing real is 60 km away.
  textureStore(outDepth, at, vec4f(min(viewDepth(z), 6e4)));
  if (z <= 0.0) { textureStore(outNormal, at, vec4f(0.0)); return; }
  // Raw depth is linear in screen space on a plane, which makes second differences a plane test.
  let l = load(at - vec2i(1, 0)); let r = load(at + vec2i(1, 0));
  let u = load(at - vec2i(0, 1)); let d = load(at + vec2i(0, 1));
  let ll = load(at - vec2i(2, 0)); let rr = load(at + vec2i(2, 0));
  let uu = load(at - vec2i(0, 2)); let dd = load(at + vec2i(0, 2));
  let p = point(at, z);
  // At the border of the picture there is only one side.
  let end = vec2i(frame.viewport.xy) - 1;
  let useLeft = at.x == end.x || (at.x > 0 && abs(2.0 * l - ll - z) < abs(2.0 * r - rr - z));
  let useUp = at.y == end.y || (at.y > 0 && abs(2.0 * u - uu - z) < abs(2.0 * d - dd - z));
  var dx: vec3f;
  var dy: vec3f;
  if (useLeft) { dx = p - point(at - vec2i(1, 0), l); } else { dx = point(at + vec2i(1, 0), r) - p; }
  if (useUp) { dy = point(at - vec2i(0, 1), u) - p; } else { dy = p - point(at + vec2i(0, 1), d); }
  let n = cross(dx, dy);
  textureStore(outNormal, at, vec4f(n / max(length(n), 1e-20), 0.0));
}
