// The line between two worlds that share a picture, and what they are called. Drawn last, one canvas pixel to one texel.
struct Split {
  canvas: vec2f,
  centre: f32,      // of the line, canvas pixels
  halfWidth: f32,
  ink: vec3f,       // display-referred, like the finished picture
  rim: f32,         // width of the paper on both sides of the ink
  paper: vec3f,
  top: f32,         // of the titles
  middle: f32,      // between them: on the line, unless that is too close to an edge
}
@group(0) @binding(0) var<uniform> split: Split;
@group(1) @binding(0) var titles: texture_2d<f32>;

/// A rectangle in canvas pixels.
fn place(vid: u32, lo: vec2f, hi: vec2f) -> vec4f {
  let p = mix(lo, hi, vec2f(f32(vid & 1u), f32(vid >> 1u))) / split.canvas;
  return vec4f(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.5, 1.0);
}

@vertex fn line(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4f {
  let reach = split.halfWidth + split.rim;
  return place(vid, vec2f(split.centre - reach, 0.0), vec2f(split.centre + reach, split.canvas.y));
}

/// Ink with a rim of paper, so that it can be seen on everything.
@fragment fn lineColor(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let d = abs(at.x - split.centre) - split.halfWidth;
  let ink = saturate(0.5 - d);
  let cover = max(ink, 0.8 * saturate(1.0 - d / split.rim));
  return vec4f(mix(split.paper, split.ink, ink) * cover, cover);
}

fn corner() -> vec2f { return round(vec2f(split.middle - 0.5 * f32(textureDimensions(titles).x), split.top)); }

@vertex fn title(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4f {
  return place(vid, corner(), corner() + vec2f(textureDimensions(titles)));
}

@fragment fn titleColor(@builtin(position) at: vec4f) -> @location(0) vec4f {
  return textureLoad(titles, vec2i(at.xy - corner()), 0);
}
