// Key-light visibility for every pixel: percentage-closer soft shadows over the cascades.
// Most pixels are far from any shadow, which shadow_coarse.wgsl lets them find out with a few looks. For the others the caster distance
// found by a blocker search sets the penumbra width, so shadows are tight at the contact and melt away from it.
// Taps follow a Vogel spiral turned by one of 16 angles in a 4x4 tile; visibility.wgsl averages the tile out again.
#import "render/common"
#import "render/shadow_plane"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var depth: texture_2d<f32>;
@group(0) @binding(2) var normals: texture_2d<f32>;
@group(0) @binding(3) var shadowMap: texture_depth_2d_array;
@group(0) @binding(4) var shadowNearest: sampler;
@group(0) @binding(5) var coarse: texture_2d_array<f32>;
@group(0) @binding(6) var outShadow: texture_storage_2d<rgba16float, write>;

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

/// Whether anything within the widest penumbra may lie between the receiver and the light.
fn mayBeShaded(c: u32, r: Receiver) -> bool {
  let reach = 0.5 * MAX_RADIUS * frame.shadowRes + 1.0;
  let lo = vec2i(floor((r.uv * frame.shadowRes - reach) / f32(BLOCK)));
  let hi = vec2i(floor((r.uv * frame.shadowRes + reach) / f32(BLOCK)));
  let tilt = r.slope - levelSlope(c);
  let slack = (abs(tilt.x) + abs(tilt.y)) * r.texel * 0.5 * f32(BLOCK);
  let size = vec2i(textureDimensions(coarse));
  for (var y = lo.y; y <= hi.y; y++) {
    for (var x = lo.x; x <= hi.x; x++) {
      if (x < 0 || y < 0 || x >= size.x || y >= size.y) { continue; }
      let middle = (vec2f(f32(x), f32(y)) + 0.5) * f32(BLOCK);
      let plane = planeDepth(r, middle) * r.range - levelled(c, middle);
      if (textureLoad(coarse, vec2i(x, y), c, 0).r < plane + slack) { return true; }
    }
  }
  return false;
}

fn softShadow(c: u32, r: Receiver, turn: f32) -> f32 {
  if (!mayBeShaded(c, r)) { return 1.0; }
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
  if (any(vec2f(id.xy) >= frame.viewport.xy) || !inRegion(i32(id.x))) { return; }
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
