// Spatial filter for the sun's visibility: three small kernels with growing gaps (Dammertz et al. 2010) in the plane of the surface.
//
// How far it may reach is known rather than guessed. A penumbra is as wide as the distance to its caster times the size of the sun,
// so where a box touches the floor the filter does nothing and the shadow stays crisp. And the more rays a pixel has gathered, the
// less it borrows: a still picture ends up as traced, unfiltered.
#import "render/trace_drawn"
override STEP: i32 = 1;

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
@group(0) @binding(2) var guide: texture_2d<u32>;
@group(0) @binding(3) var normals: texture_2d<f32>;
@group(0) @binding(4) var tiles: texture_2d<f32>;
@group(0) @binding(5) var rays: texture_2d<f32>;                              // only read by prepare()
@group(0) @binding(6) var source: texture_2d<f32>;
@group(0) @binding(7) var result: texture_storage_2d<rgba16float, write>;      // sun, reach in pixels, rays

#import "render/trace_history"

/// Rays that a filtered pixel should rest on.
const WANTED: f32 = 120.0;

/// Starts the chain: works out the reach of each pixel from the casters found around it.
@compute @workgroup_size(8, 8)
fn prepare(@builtin(global_invocation_id) id: vec3u) {
  let at = vec2i(id.xy);
  let top = vec2i(frame.viewport.xy) - 1;
  if (any(at > top)) { return; }
  let light = textureLoad(source, at, 0);
  var reach = 0.0;
  if (textureLoad(tiles, at / TILE, 0).z > 0.0) {
    let g = textureLoad(guide, at, 0);
    var sum = vec2f(0.0);
    for (var y = -2; y <= 2; y++) {
      for (var x = -2; x <= 2; x++) {
        // Every other pixel: a wider look for the same price.
        let o = clamp(at + 2 * vec2i(x, y) + vec2i(y & 1, x & 1), vec2i(0), top);
        let r = textureLoad(rays, o, 0);
        if (r.r >= 0.0 && r.r < 1.0 && textureLoad(guide, o, 0).y == g.y) { sum += vec2f(r.b, 1.0) * (1.0 - r.r); }
      }
    }
    // Without a caster in sight, trust the tile. Even the sharpest edge is one pixel wide.
    let caster = select(0.0, sum.x / sum.y * frame.sun.w * frame.right.w / bitcast<f32>(g.x), sum.y > 0.0);
    reach = min(0.6 + 0.8 * select(caster, 0.5 * textureLoad(tiles, at / TILE, 0).z, sum.y == 0.0), sqrt(WANTED / (PI * max(light.z, 1.0))));
  }
  // A pixel without rays of its own has to get as far as the next scout, but no further, or it would blur what the scout shows sharp.
  if (light.z < 0.5) { reach = max(reach, select(2.8, 1.4, trace.scouts >= 4u)); }
  textureStore(result, at, vec4f(light.x, reach, light.z, 0.0));
}

@compute @workgroup_size(8, 8)
fn blur(@builtin(global_invocation_id) id: vec3u) {
  let at = vec2i(id.xy);
  let size = vec2i(frame.viewport.xy);
  if (any(at >= size)) { return; }
  let centre = textureLoad(source, at, 0);
  // The gaps double, so a kernel is due once the reach has outgrown everything the smaller ones cover.
  let strength = saturate(centre.y / f32(STEP) - 0.4);
  if (strength == 0.0) { textureStore(result, at, centre); return; }
  let g = textureLoad(guide, at, 0);
  let z = bitcast<f32>(g.x);
  let n = textureLoad(normals, at, 0).xyz;
  let p = worldAt(pixelNdc(vec2f(at) + frame.depthSample.xy), z);
  let slack = 1.5 * z / frame.right.w + 1e-4;
  var total = 4.0 * trust(centre.z, 8.0);
  var sum = centre.x * total;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let o = at + vec2i(x, y) * STEP;
      if ((x == 0 && y == 0) || any(o < vec2i(0)) || any(o >= size)) { continue; }
      let other = textureLoad(guide, o, 0);
      if (other.y == KEY_SKY || dot(n, textureLoad(normals, o, 0).xyz) < 0.9) { continue; }
      let q = worldAt(pixelNdc(vec2f(o) + frame.depthSample.xy), bitcast<f32>(other.x));
      let s = textureLoad(source, o, 0);
      let w = select(2.0, 1.0, x != 0 && y != 0) * strength * trust(s.z, 8.0) * saturate(1.5 - abs(dot(n, q - p)) / slack);
      sum += s.x * w;
      total += w;
    }
  }
  if (total == 0.0) { textureStore(result, at, centre); return; }
  textureStore(result, at, vec4f(sum / total, centre.y, max(centre.z, 1.0), 0.0));
}
