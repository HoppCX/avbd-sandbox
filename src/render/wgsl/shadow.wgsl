// Key-light visibility for every pixel: percentage-closer soft shadows over the cascades.
// The caster distance found by a blocker search sets the penumbra width, so shadows are tight at the contact and melt away
// from it. Taps follow a Vogel spiral turned by one of 16 angles in a 4x4 tile; visibility.wgsl averages the tile out again.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var depth: texture_2d<f32>;
@group(0) @binding(2) var normals: texture_2d<f32>;
@group(0) @binding(3) var shadowMap: texture_depth_2d_array;
@group(0) @binding(4) var shadowNearest: sampler;
@group(0) @binding(5) var outShadow: texture_storage_2d<rgba16float, write>;

/// Widest penumbra, as a share of the cascade's half width (about 26 texels at 2048).
const MAX_RADIUS: f32 = 0.026;

fn vogel(i: u32, count: u32, turn: f32) -> vec2f {
  let r = sqrt((f32(i) + 0.5) / f32(count));
  let a = f32(i) * 2.39996323 + turn;
  return r * vec2f(cos(a), sin(a));
}

/// 0..15 in an ordered-dither arrangement: neighbours get very different angles.
fn tile(at: vec2u) -> f32 {
  let x = at.x & 3u;
  let y = at.y & 3u;
  let b = ((x & 1u) ^ (y & 1u)) * 8u + (y & 1u) * 4u + (((x >> 1u) ^ (y >> 1u)) & 1u) * 2u + ((y >> 1u) & 1u);
  return f32(b);
}

struct Receiver { uv: vec2f, z: f32, slope: vec2f, texel: f32, extent: f32, range: f32 }

/// Position and depth gradient in one cascade.
fn receiverIn(c: u32, pos: vec3f, n: vec3f) -> Receiver {
  let info = frame.cascades[c];
  let m = frame.views[VIEW_CASCADE0 + c];
  let toward = select(-n, n, dot(n, frame.sun.xyz) >= 0.0);
  let nl = max(dot(toward, frame.sun.xyz), 0.0);
  // The offset is always towards the light, even on faces turned away from it: solid bodies still shade those, while thin
  // cloth receives the light that falls on its far side.
  // Where the light only grazes, a triangle mesh shades itself in facets that its smooth normals do not have. A larger offset
  // along the normal lifts the receiver over those; it cannot detach a shadow visibly, because such faces are nearly dark.
  let grazing = 1.0 - smoothstep(0.05, 0.45, nl);
  let p = pos + (toward * mix(0.3, 2.5, grazing) + frame.sun.xyz * 0.3) * info.x;
  let q = m * vec4f(p, 1.0);
  let axisX = vec3f(m[0].x, m[1].x, m[2].x) * info.y;
  let axisY = vec3f(m[0].y, m[1].y, m[2].y) * info.y;
  // On the plane n.(dx X + dy Y + dz Z) = 0 with Z = -sun, so dz follows from dx and dy.
  let slope = clamp(vec2f(dot(toward, axisX), dot(toward, axisY)) / max(nl, 0.08), vec2f(-6.0), vec2f(6.0));
  return Receiver(vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5), q.z, slope, info.x, info.y, info.z);
}

/// Depth of the receiving plane at a point of the shadow map given in texels. Comparing every texel with the plane at that
/// texel's own centre leaves nothing for a depth bias to hide, so shadows can start right at the contact.
fn planeDepth(r: Receiver, texel: vec2f) -> f32 {
  let offset = (texel / frame.shadowRes - r.uv) * vec2f(2.0, -2.0) * r.extent;
  return r.z + dot(r.slope, offset) / r.range;
}

/// Bilinear percentage-closer lookup with an individual reference depth for each of the four texels.
fn compareAt(c: u32, r: Receiver, uv: vec2f) -> f32 {
  let p = uv * frame.shadowRes - 0.5;
  let corner = floor(p);
  let f = p - corner;
  let stored = textureGather(shadowMap, shadowNearest, (corner + 1.0) / frame.shadowRes, c);
  // Gather order: (0,1) (1,1) (1,0) (0,0).
  let reference = vec4f(planeDepth(r, corner + vec2f(0.5, 1.5)), planeDepth(r, corner + 1.5), planeDepth(r, corner + vec2f(1.5, 0.5)), planeDepth(r, corner + 0.5));
  let open = vec4f(stored >= reference);
  return dot(open, vec4f((1.0 - f.x) * f.y, f.x * f.y, f.x * (1.0 - f.y), (1.0 - f.x) * (1.0 - f.y)));
}

fn softShadow(c: u32, r: Receiver, turn: f32) -> f32 {
  let uvPerMetre = vec2f(0.5, -0.5) / r.extent;
  let widest = MAX_RADIUS * r.extent;
  let searchTaps = u32(frame.effort.x);
  let filterTaps = u32(frame.effort.y);
  var blockers = 0.0;
  var gapSum = 0.0;
  for (var i = 0u; i < searchTaps; i++) {
    let at = floor((r.uv + vogel(i, searchTaps, turn) * widest * uvPerMetre) * frame.shadowRes);
    let gap = planeDepth(r, at + 0.5) - textureLoad(shadowMap, clamp(vec2i(at), vec2i(0), vec2i(i32(frame.shadowRes) - 1)), c, 0);
    if (gap > 0.0) { blockers += 1.0; gapSum += gap; }
  }
  if (blockers == 0.0) { return compareAt(c, r, r.uv); }
  // The search disc is at least as wide as any filter, so a fully blocked search means full shadow.
  if (blockers == f32(searchTaps)) { return 0.0; }
  let radius = clamp(gapSum / blockers * r.range * frame.sun.w, 1.1 * r.texel, widest);
  var sum = 0.0;
  for (var i = 0u; i < filterTaps; i++) {
    sum += compareAt(c, r, r.uv + vogel(i, filterTaps, turn) * radius * uvPerMetre);
  }
  return sum / f32(filterTaps);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(vec2f(id.xy) >= frame.viewport.xy)) { return; }
  let z = textureLoad(depth, id.xy, 0).r;
  var lit = 1.0;
  if (z < frame.pool.w * 4.0) {
    let pos = worldAt(pixelNdc(vec2f(id.xy) + frame.depthSample.xy), z);
    let n = textureLoad(normals, id.xy, 0).xyz;
    let index = tile(id.xy);
    // Cascades overlap; dithering the switch over a band hides the change in sharpness.
    let switchAt = 1.0 - MAX_RADIUS * 1.5 - 0.1 * (index + 0.5) / 16.0;
    for (var c = 0u; c < CASCADES; c++) {
      let r = receiverIn(c, pos, n);
      let reach = max(abs(r.uv.x - 0.5), abs(r.uv.y - 0.5)) * 2.0;
      if (reach < switchAt && r.z < 1.0) {
        lit = softShadow(c, r, index * (2.0 * PI / 16.0));
        if (c == CASCADES - 1u) { lit = mix(lit, 1.0, smoothstep(0.7, 0.85, reach)); }
        break;
      }
    }
  }
  textureStore(outShadow, id.xy, vec4f(lit, 0.0, z, 0.0));
}
