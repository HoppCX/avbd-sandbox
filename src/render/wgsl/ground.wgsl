// The studio floor: a plane that is exactly the colour of the void wherever nothing shades it, carrying a drafting grid.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
#import "render/lighting"

const SECTORS: u32 = 48u;
const RINGS: u32 = 28u;
/// How far the occlusion, squared, also dims the key light. More than physics asks for, and more than on the objects: white paper sits on
/// the shoulder of the tone curve, which would flatten the thin dark line that puts a thing on the ground instead of in front of it.
const CONTACT: f32 = 0.75;

/// A disc under the eye whose rings grow geometrically out to about 30 km. Every triangle is about as large as it is far away:
/// interpolating depth across one enormous quad instead loses enough precision to shift shadows by decimetres.
@vertex fn ground(@builtin(vertex_index) vid: u32) -> @builtin(position) @invariant vec4f {
  let quad = vid / 6u;
  let k = vid % 6u;
  let sector = quad % SECTORS + select(0u, 1u, k == 1u || k == 2u || k == 4u);
  let ring = quad / SECTORS + select(0u, 1u, k == 2u || k == 4u || k == 5u);
  let height = max(frame.eye.y - frame.ground.w, 0.01);
  let r = select(0.5 * height * pow(60000.0 / height, f32(max(ring, 1u) - 1u) / f32(RINGS - 1u)), 0.0, ring == 0u);
  let a = f32(sector % SECTORS) * 2.0 * PI / f32(SECTORS);
  return frame.views[0] * vec4f(frame.eye.x + r * cos(a), frame.ground.w, frame.eye.z + r * sin(a), 1.0);
}

@vertex fn backdrop(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4f {
  return vec4f(f32(vid & 1u) * 4.0 - 1.0, f32(vid >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

@fragment fn backdropLit(@builtin(position) at: vec4f) -> @location(0) vec4f {
  return vec4f(toPicture(voidAt(normalize(worldAt(pixelNdc(at.xy), 1.0) - frame.eye.xyz))), 1.0);
}

/// Coverage of grid lines `width` metres wide and `cell` apart, averaged over the pixel footprint.
fn gridLines(p: vec2f, cell: f32, px: vec2f) -> f32 {
  let w = max(px, vec2f(1e-6));
  let d = abs(fract(p / cell - 0.5) - 0.5) * cell;
  // The pen starts at the middle and draws every line outwards.
  let drawn = saturate((frame.focusPoint.w - abs(p.x - frame.focusPoint.x) - abs(p.y - frame.focusPoint.z)) / w + 0.5);
  let line = drawn * saturate(1.15 - d / w) * min(vec2f(1.0), 0.0035 * cell / w + 0.55);
  // Dissolve before neighbouring lines run together. Both directions at once: at grazing angles one alone would leave hatched patches.
  let keep = 1.0 - smoothstep(0.06, 0.22, max(w.x, w.y) / cell);
  return max(line.x, line.y) * keep;
}

@fragment fn groundLit(@builtin(position) at: vec4f) -> @location(0) vec4f {
  // Intersecting the pixel's ray is exact where interpolating a 20 km quad would not be.
  let dir = worldAt(pixelNdc(at.xy), 1.0) - frame.eye.xyz;
  let pos = frame.eye.xyz + dir * ((frame.ground.w - frame.eye.y) / min(dir.y, -1e-7));
  let px = fwidth(pos.xz);
  let depth = viewDepth(at.z);
  let depthSlope = fwidth(depth);

  let vis = visibilityAt(at.xy, depth, depthSlope, vec3f(0.0, 1.0, 0.0));
  let up = frame.sky.rgb;
  let key = frame.sunColor.rgb * frame.sun.y;
  let light = (key * vis.key * mix(1.0, vis.open * vis.open, CONTACT) + up * multiBounce(vis.open, vec3f(0.6))) / (key + up);

  let reach = length(pos.xz - frame.focusPoint.xz);
  let pool = 1.0 - smoothstep(frame.pool.x, frame.pool.y, reach);
  var color = mix(frame.voidLow.rgb, frame.ground.rgb * (1.0 + frame.heart.rgb * (1.0 - smoothstep(0.0, frame.pool.x * 2.5, reach))), pool) * mix(vec3f(1.0), light, max(pool, 0.35));

  // Colours from what stands near, and its reflection.
  color = max(color + vis.near * pool * (1.0 - vis.doubt), vec3f(0.0));

  // Metre lines, heavier every ten; finer and coarser decades take over with distance.
  let grid = max(max(gridLines(pos.xz, 0.1, px) * 0.3, gridLines(pos.xz, 1.0, px) * 0.55), max(gridLines(pos.xz, 10.0, px), gridLines(pos.xz, 100.0, px)));
  let fade = 1.0 - smoothstep(frame.pool.x * 0.6, frame.pool.x * 3.0, reach);
  color = mix(color, frame.ink.rgb * mix(vec3f(1.0), light, 0.5), grid * fade * frame.ink.w);
  return vec4f(toPicture(haze(color, pos)), 1.0);
}
