// Restrained glare: only what is clearly brighter than white paper spills over. Downsample with the 13-tap filter of
// Jimenez (2014), then add tent-filtered coarser levels back up.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var bilinear: sampler;
@group(0) @binding(2) var fine: texture_2d<f32>;
@group(0) @binding(3) var coarse: texture_2d<f32>;
@group(0) @binding(4) var out: texture_storage_2d<rgba16float, write>;

fn weightOf(c: vec3f) -> f32 { return 1.0 / (1.0 + max(c.r, max(c.g, c.b))); }

/// Keeps radiance above 1.4 with a soft knee; the void of the day theme sits near 1.2.
fn bright(c: vec3f) -> vec3f {
  let peak = max(c.r, max(c.g, c.b));
  let knee = clamp(peak - 1.25, 0.0, 0.3);
  return min(c * max(knee * knee / 0.6, peak - 1.4) / max(peak, 1e-4), vec3f(12.0));
}

fn tap(uv: vec2f, first: bool) -> vec4f {
  var c = textureSampleLevel(fine, bilinear, uv, 0.0).rgb;
  if (!first) { return vec4f(c, 1.0); }
  // Nothing should be NaN, but if one pixel ever is, it must not spread into a blot.
  c = select(vec3f(0.0), bright(fromPicture(c)), sane(c));
  // Averaging by inverse brightness stops single hot pixels from flickering.
  let w = weightOf(c);
  return vec4f(c * w, w);
}

fn downsample(id: vec2u, first: bool) {
  let size = textureDimensions(out);
  if (any(id >= size)) { return; }
  let uv = (vec2f(id) + 0.5) / vec2f(size);
  let t = 1.0 / vec2f(textureDimensions(fine));
  var sum = tap(uv, first) * 0.125;
  for (var i = 0u; i < 4u; i++) {
    let c = vec2f(select(-1.0, 1.0, (i & 1u) != 0u), select(-1.0, 1.0, (i & 2u) != 0u));
    sum += tap(uv + c * t, first) * 0.125;
    sum += tap(uv + c * 2.0 * t, first) * 0.03125;
    sum += tap(uv + select(vec2f(c.x, 0.0), vec2f(0.0, c.x), i > 1u) * 2.0 * t, first) * 0.0625;
  }
  textureStore(out, id, vec4f(sum.rgb / sum.a, 1.0));
}

@compute @workgroup_size(8, 8) fn extract(@builtin(global_invocation_id) id: vec3u) { downsample(id.xy, true); }
@compute @workgroup_size(8, 8) fn down(@builtin(global_invocation_id) id: vec3u) { downsample(id.xy, false); }

@compute @workgroup_size(8, 8)
fn up(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let t = 1.0 / vec2f(textureDimensions(coarse));
  var sum = vec3f(0.0);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let w = f32((2 - abs(x)) * (2 - abs(y))) / 16.0;
      sum += textureSampleLevel(coarse, bilinear, uv + vec2f(f32(x), f32(y)) * t, 0.0).rgb * w;
    }
  }
  textureStore(out, id.xy, vec4f(textureLoad(fine, id.xy, 0).rgb + sum, 1.0));
}
