// Exposure, glare, tone curve, hover outline, dither. Output is display-referred sRGB.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var bilinear: sampler;
@group(0) @binding(2) var scene: texture_2d<f32>;
@group(0) @binding(3) var glare: texture_2d<f32>;
@group(0) @binding(4) var outline: texture_2d<f32>;

@group(0) @binding(5) var held: texture_2d<f32>;   // the previous scene, while it fades

@vertex fn full(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4f {
  return vec4f(f32(vid & 1u) * 4.0 - 1.0, f32(vid >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

/// Shoulder of Khronos PBR Neutral, mirrored by toneMap() in color.ts.
fn toneMap(c: vec3f) -> vec3f {
  let start = 0.76;
  let peak = max(c.r, max(c.g, c.b));
  if (peak <= start) { return c; }
  let d = 1.0 - start;
  let newPeak = 1.0 - d * d / (peak + d - start);
  let g = 1.0 - 1.0 / (0.15 * (peak - newPeak) + 1.0);
  return mix(c * newPeak / peak, vec3f(newPeak), g);
}

fn encode(c: vec3f) -> vec3f {
  let v = saturate(c);
  return select(1.055 * pow(v, vec3f(1.0 / 2.4)) - 0.055, v * 12.92, v <= vec3f(0.0031308));
}

@fragment fn main(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let uv = at.xy * frame.canvas.zw;
  var color = fromPicture(textureSampleLevel(scene, bilinear, uv, 0.0).rgb);
  if ((frame.flags & FF_BLOOM) != 0u) { color += textureSampleLevel(glare, bilinear, uv, 0.0).rgb * frame.bloom; }
  var shown = encode(toneMap(color * frame.exposure));
  if (frame.accent.w > 0.0) {
    let past = encode(toneMap(fromPicture(textureSampleLevel(held, bilinear, uv, 0.0).rgb) * frame.exposure));
    shown = mix(shown, past, frame.accent.w);
  }
  if ((frame.flags & FF_OUTLINE) != 0u) {
    let inside = textureSampleLevel(outline, bilinear, uv, 0.0).r;
    let radius = max(1.5, frame.canvas.y / 450.0);
    var near = 0.0;
    for (var i = 0; i < 12; i++) {
      let a = f32(i) * PI / 6.0;
      near = max(near, textureSampleLevel(outline, bilinear, uv + vec2f(cos(a), sin(a)) * radius * frame.canvas.zw, 0.0).r);
    }
    let accent = encode(frame.accent.rgb);
    let breathe = 0.5 + 0.5 * sin(frame.time * 4.0);
    shown = mix(shown, accent, inside * (0.07 + 0.04 * breathe));
    shown = mix(shown, accent, near * (1.0 - inside));
  }
  // Triangular noise of one code value hides the steps of an 8-bit canvas in the long soft gradients.
  let n = vec2f(fract(52.9829189 * fract(dot(at.xy, vec2f(0.06711056, 0.00583715)))), fract(52.9829189 * fract(dot(at.yx + 17.0, vec2f(0.06711056, 0.00583715)))));
  return vec4f(shown + (n.x + n.y - 1.0) * 0.5 / 255.0, 1.0);
}
