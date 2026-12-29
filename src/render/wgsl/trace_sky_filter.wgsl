// Spatial filter for ambient occlusion, at half resolution: the signal is soft, and one ray per block of 2x2 pixels needs a wide window.
// Three kernels with gaps of 1, 2 and 4 average over some 7, 31 and 132 blocks. Each is only used while the ones before it leave too few rays
// behind a result, so contact shadows stay narrow even while everything moves.
#import "render/trace_drawn"
#import "render/trace_history"
override STEP: i32 = 1;

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
@group(0) @binding(2) var guide: texture_2d<u32>;
@group(0) @binding(3) var normals: texture_2d<f32>;
@group(0) @binding(4) var source: texture_2d<f32>;
@group(0) @binding(5) var result: texture_storage_2d<rgba16float, write>;      // sky, rays

/// Rays that a filtered block should rest on.
const WANTED: f32 = 600.0;

fn halfSize() -> vec2i { return (vec2i(frame.viewport.xy) + 1) / 2; }
/// The full-resolution pixel whose depth and normal stand for a block.
fn pixelOf(at: vec2i) -> vec2i { return min(at * 2, vec2i(frame.viewport.xy) - 1); }
fn pointAt(pixel: vec2i, z: f32) -> vec3f { return worldAt(pixelNdc(vec2f(pixel) + frame.depthSample.xy), z); }

/// Gathers the rays of each block of four pixels, as far as they lie on one surface.
@compute @workgroup_size(8, 8)
fn pool(@builtin(global_invocation_id) id: vec3u) {
  let at = vec2i(id.xy);
  if (any(at >= halfSize())) { return; }
  let pixel = pixelOf(at);
  let g = textureLoad(guide, pixel, 0);
  if (g.y == KEY_SKY) { textureStore(result, at, vec4f(1.0, 0.0, 0.0, 0.0)); return; }
  let z = bitcast<f32>(g.x);
  let n = textureLoad(normals, pixel, 0).xyz;
  let p = pointAt(pixel, z);
  var sum = 0.0;
  var rays = 0.0;
  for (var i = 0; i < 4; i++) {
    let o = min(pixel + vec2i(i & 1, i >> 1), vec2i(frame.viewport.xy) - 1);
    let other = textureLoad(guide, o, 0);
    if (other.y == KEY_SKY || dot(n, textureLoad(normals, o, 0).xyz) < 0.9) { continue; }
    if (abs(dot(n, pointAt(o, bitcast<f32>(other.x)) - p)) > 3.0 * z / frame.right.w + 1e-4) { continue; }
    let s = textureLoad(source, o, 0);
    sum += s.y * s.w;
    rays += s.w;
  }
  textureStore(result, at, vec4f(sum / max(rays, 1e-3), rays, 0.0, 0.0));
}

@compute @workgroup_size(8, 8)
fn blur(@builtin(global_invocation_id) id: vec3u) {
  let at = vec2i(id.xy);
  let size = halfSize();
  if (any(at >= size)) { return; }
  let centre = textureLoad(source, at, 0);
  let strength = saturate(1.5 - centre.y * f32(STEP * STEP * STEP) / WANTED);
  let g = textureLoad(guide, pixelOf(at), 0);
  if (strength == 0.0 || g.y == KEY_SKY) { textureStore(result, at, centre); return; }
  let z = bitcast<f32>(g.x);
  let n = textureLoad(normals, pixelOf(at), 0).xyz;
  let p = pointAt(pixelOf(at), z);
  // Curved surfaces leave the plane by a little more with every step.
  let slack = (2.0 + 1.0 * f32(STEP)) * z / frame.right.w + 1e-4;
  var total = 4.0 * trust(centre.y, 16.0);
  var sum = centre.x * total;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let o = at + vec2i(x, y) * STEP;
      if ((x == 0 && y == 0) || any(o < vec2i(0)) || any(o >= size)) { continue; }
      let other = textureLoad(guide, pixelOf(o), 0);
      if (other.y == KEY_SKY) { continue; }
      let facing = saturate(dot(n, textureLoad(normals, pixelOf(o), 0).xyz) * 8.0 - 7.0);
      let q = pointAt(pixelOf(o), bitcast<f32>(other.x));
      let s = textureLoad(source, o, 0);
      let w = select(2.0, 1.0, x != 0 && y != 0) * strength * facing * trust(s.y, 16.0) * saturate(1.5 - abs(dot(n, q - p)) / slack);
      sum += s.x * w;
      total += w;
    }
  }
  if (total == 0.0) { textureStore(result, at, centre); return; }
  textureStore(result, at, vec4f(sum / total, max(centre.y, 1.0), 0.0, 0.0));
}
