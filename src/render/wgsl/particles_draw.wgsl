// Dust as soft balls of haze, sparks as streaks of light. Dust is gathered at half resolution without regard to order (weighted blending, McGuire and
// Bavoil 2013) and laid over the picture by `compose`; nothing has to be sorted and nothing flickers as puffs pass each other.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
#import "render/lighting"
#import "render/patterns"
#import "render/particles_live"
@group(1) @binding(0) var<storage, read> live: array<Live>;
@group(1) @binding(0) var dust: texture_2d<f32>;
@group(1) @binding(1) var veil: texture_2d<f32>;     // what still shows through

fn cornerOf(vid: u32) -> vec2f {
  return vec2f(select(-1.0, 1.0, vid == 1u || vid == 2u || vid == 4u), select(-1.0, 1.0, vid == 2u || vid == 4u || vid == 5u));
}

struct Puff {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,                                 // -1..1 across the ball
  @location(1) @interpolate(flat) index: u32,
}

@vertex fn puff(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Puff {
  let l = live[iid];
  let corner = cornerOf(vid);
  let world = l.p + (normalize(frame.right.xyz) * corner.x + normalize(frame.up.xyz) * corner.y) * l.radius;
  return Puff(frame.views[0] * vec4f(world, 1.0), corner, iid);
}

struct Gathered { @location(0) sum: vec4f, @location(1) veil: vec4f }

@fragment fn haziness(v: Puff) -> Gathered {
  let l = live[v.index];
  let d2 = dot(v.at, v.at);
  if (d2 >= 1.0) { discard; }
  let bulge = sqrt(1.0 - d2);
  let centre = dot(l.p - frame.eye.xyz, frame.forward.xyz);
  let scene = textureLoad(visibility, vec2i(v.clip.xy) * 2 + 1, 0).b;
  // How far the view passes through the ball before it meets something solid, 0..1. So no puff ever shows an edge where it touches the scene.
  let front = max(centre - bulge * l.radius, frame.eye.w);
  let thick = saturate((min(centre + bulge * l.radius, scene) - front) / (2.0 * l.radius));
  // Wisps: noise in a ball that turns slowly, eating far into the rim, or a lone puff would look like a disc.
  let q = vec3f(v.at, bulge) * 1.7 + vec3f(l.seed, l.seed * 0.7, -l.seed * 1.3);
  let wisp = 0.65 * valueNoise(q) + 0.35 * valueNoise(q * 2.3 + 7.0);
  let body = smoothstep(0.0, 1.0, 1.0 - d2 * (1.0 + 2.2 * saturate(2.4 * (0.5 - wisp) + 0.5)));
  let alpha = l.alpha * (1.0 - exp(-2.4 * thick * body)) * 1.1;
  if (alpha < 0.002) { discard; }
  let n = normalize(frame.right.xyz) * v.at.x + normalize(frame.up.xyz) * v.at.y - frame.forward.xyz * bulge;
  let shade = 0.94 + 0.14 * dot(n, frame.sun.xyz) + 0.16 * (wisp - 0.5);
  let color = haze(l.color * shade, l.p);
  let weight = 1.0 / (0.05 + pow(max(centre, 0.0) / frame.forward.w, 3.0));
  return Gathered(vec4f(color, 1.0) * alpha * weight, vec4f(alpha));
}

@vertex fn sheet(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4f {
  return vec4f(f32(vid & 1u) * 4.0 - 1.0, f32(vid >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

/// Of the four coarse pixels around this one, those that saw the same depth count.
@fragment fn compose(@builtin(position) clip: vec4f) -> @location(0) vec4f {
  let at = vec2i(clip.xy);
  let last = vec2i(textureDimensions(dust)) - 1;
  let p = clip.xy * 0.5 - 0.5;
  let corner = vec2i(floor(p));
  let f = p - floor(p);
  let depth = textureLoad(visibility, at, 0).b;
  var sum = vec4f(0.0);
  var open = 0.0;
  var total = 0.0;
  var clearest = 1.0;
  for (var i = 0; i < 4; i++) {
    let o = vec2i(i & 1, i >> 1);
    let q = clamp(corner + o, vec2i(0), last);
    let through = textureLoad(veil, q, 0).r;
    clearest = min(clearest, through);
    let there = textureLoad(visibility, min(q * 2 + 1, vec2i(frame.viewport.xy) - 1), 0).b;
    let w = (select(1.0 - f.x, f.x, o.x == 1) * select(1.0 - f.y, f.y, o.y == 1) + 0.01) / (0.02 + abs(there - depth) / depth);
    sum += w * textureLoad(dust, q, 0);
    open += w * through;
    total += w;
  }
  if (clearest > 0.998) { discard; }
  let alpha = 1.0 - open / total;
  return vec4f(toPicture(sum.rgb / max(sum.a, 1e-5)) * alpha, alpha);
}

struct Streak {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,                                 // along 0..1 from the head, across -1..1
  @location(1) invDepth: f32,
  @location(2) @interpolate(flat) color: vec4f,
}

@vertex fn spark(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Streak {
  let l = live[$DUSTu + iid];
  let head = frame.views[0] * vec4f(l.p, 1.0);
  let tail = frame.views[0] * vec4f(l.p + l.along, 1.0);
  if (head.w < frame.eye.w || tail.w < frame.eye.w) { return Streak(vec4f(0.0, 0.0, -1.0, 1.0), vec2f(0.0), 0.0, vec4f(0.0)); }
  let toPx = 0.5 * frame.viewport.xy;
  let a = head.xy / head.w * toPx;
  let b = tail.xy / tail.w * toPx;
  // At least a pixel wide. What is thinner gets fainter instead.
  let wide = l.radius * frame.right.w / head.w;
  let half = max(wide, 0.75);
  let span = b - a;
  let len = length(span);
  let dir = select(vec2f(1.0, 0.0), span / max(len, 1e-4), len > 0.01);
  let corner = cornerOf(vid);
  let end = select(0.0, 1.0, corner.x > 0.0);
  let px = mix(a, b, end) + dir * corner.x * (half + 0.5) + vec2f(-dir.y, dir.x) * corner.y * (half + 0.5);
  let faint = max(min(wide / half, 1.0), 0.35);
  return Streak(vec4f(px / toPx, 0.5, 1.0), vec2f(end, corner.y), mix(1.0 / head.w, 1.0 / tail.w, end), vec4f(l.color, l.alpha * faint));
}

@fragment fn glow(s: Streak) -> @location(0) vec4f {
  if (textureLoad(visibility, vec2i(s.clip.xy), 0).b < 0.995 / s.invDepth) { discard; }
  // The head is the brightest: it is where the spark is now.
  let alpha = s.color.a * (1.0 - s.at.x * 0.85) * (1.0 - s.at.y * s.at.y * 0.6);
  return vec4f(toPicture(s.color.rgb) * alpha, alpha);
}
