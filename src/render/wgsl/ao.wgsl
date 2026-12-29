// Ground-truth ambient occlusion (Jimenez, Wu, Pesce, Jarabo 2016) at half resolution: for each of one or two screen-space slices,
// find the horizons on both sides and integrate the cosine-weighted visible arc between them in closed form.
//
// What hides the sky sends light of its own. Every sample that raises the horizon takes a slice of the arc, and the picture of the previous
// frame says how bright and of which colour it is there. So neighbours tint each other, and because that picture has this light in it already,
// light bounces more than once.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var depth: texture_2d<f32>;
@group(0) @binding(2) var normals: texture_2d<f32>;
@group(0) @binding(3) var picture: texture_2d<f32>;
@group(0) @binding(4) var outAo: texture_storage_2d<rgba16float, write>;   // rgb = light from neighbours, a = open share of the sky

const STEPS: u32 = 6u;

fn tile(at: vec2u) -> vec2f {
  // Direction and step offsets decorrelated over a 4x4 tile, which the blur averages exactly.
  let direction = ((at.x + at.y) & 3u) * 4u + (at.x & 3u);
  let offset = (at.y - at.x) & 3u;
  return vec2f((f32(direction) + 0.5) / 16.0, (f32(offset) + 0.5) / 4.0);
}

/// View space with z forwards: x right, y up.
fn viewAt(uv: vec2f, z: f32, tanXY: vec2f) -> vec3f {
  return vec3f((uv.x * 2.0 - 1.0) * tanXY.x, (1.0 - uv.y * 2.0) * tanXY.y, 1.0) * z;
}

/// Share of the light that comes from between the direction to the eye and an angle `h` from there, within one slice.
fn arcTo(h: f32, gamma: f32, sinG: f32, cosG: f32) -> f32 { return 0.25 * (cosG + 2.0 * h * sinG - cos(2.0 * h - gamma)); }

/// Limited, so that a lamp of a few pixels does not turn into flickering spots.
fn pictureAt(at: vec2f) -> vec3f {
  if (any(at < vec2f(0.0)) || any(at >= frame.viewport.xy)) { return vec3f(0.0); }
  // Beyond the divider the picture shows another world.
  let own = vec2f(clamp(at.x, frame.region.z, frame.region.w - 1.0), at.y);
  return min(fromPicture(textureLoad(picture, vec2u(own), 0).rgb), vec3f(3.0));
}

const MIRROR_STEPS: u32 = 14u;

/// What a slightly glossy sheet shows of the things that stand on it: how far their reflection differs from that of the empty sky. The ray goes
/// through the depth of this frame. Its direction varies over the 4x4 tile, so the blur makes the reflection softer the further it has to go.
fn mirrored(p: vec3f, tanXY: vec2f, at: vec2u, shift: vec2f) -> vec3f {
  let up = vec3f(frame.right.y / tanXY.x, frame.up.y / tanXY.y, frame.forward.y);   // the vertical, in view space
  let eye = normalize(p);
  let grain = tile(at) - 0.5;
  let turn = 2.0 * PI * tile(at.yx).x;
  let r = normalize(reflect(eye, up) + 0.05 * abs(grain.x) * 2.0 * vec3f(cos(turn), sin(turn), 0.0));
  let reach = 0.55 * frame.forward.w;
  var last = 0.0;
  for (var i = 0u; i < MIRROR_STEPS; i++) {
    let s = (f32(i) + 0.75 + 0.5 * grain.y) / f32(MIRROR_STEPS);
    var t = s * s * reach;
    var q = p + r * t;
    if (q.z <= frame.eye.w) { break; }
    var uv = vec2f(q.x / (q.z * tanXY.x) * 0.5 + 0.5, 0.5 - q.y / (q.z * tanXY.y) * 0.5);
    if (any(uv < vec2f(0.0)) || any(uv >= vec2f(1.0)) || !inRegion(i32(uv.x * frame.viewport.x))) { break; }
    let behind = q.z - textureLoad(depth, vec2u(uv * frame.viewport.xy), 0).r;
    if (behind > 1e-3 * q.z && behind < 1.5 * (t - last) + 0.01 * reach) {
      var near = last;
      for (var k = 0; k < 4; k++) {
        let middle = 0.5 * (near + t);
        q = p + r * middle;
        uv = vec2f(q.x / (q.z * tanXY.x) * 0.5 + 0.5, 0.5 - q.y / (q.z * tanXY.y) * 0.5);
        if (q.z > textureLoad(depth, vec2u(uv * frame.viewport.xy), 0).r) { t = middle; } else { near = middle; }
      }
      let fresnel = 0.04 + 0.96 * pow(1.0 - saturate(dot(-eye, up)), 5.0);
      let margin = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
      let fade = (1.0 - s) * saturate(margin * 12.0);
      return frame.effort.w * fresnel * fade * (pictureAt(uv * frame.viewport.xy + shift) - frame.voidLow.rgb);
    }
    last = t;
  }
  return vec3f(0.0);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(frame.viewport.xy);
  let half = (size + 1u) / 2u;
  if (any(id.xy >= half)) { return; }
  let full = min(id.xy * 2u, size - 1u);
  if (!inRegion(i32(full.x))) { return; }
  let z = textureLoad(depth, full, 0).r;
  if (z > frame.pool.w * 1.5) { textureStore(outAo, id.xy, vec4f(0.0, 0.0, 0.0, 1.0)); return; }

  let tanXY = vec2f(length(frame.right.xyz), length(frame.up.xyz));
  let uv = (vec2f(full) + frame.depthSample.xy) * frame.viewport.zw;
  let wn = textureLoad(normals, full, 0).xyz;
  let n = normalize(vec3f(dot(wn, frame.right.xyz) / tanXY.x, dot(wn, frame.up.xyz) / tanXY.y, dot(wn, frame.forward.xyz)));
  // Nudged towards the eye so the surface does not occlude itself through depth quantisation.
  let p = viewAt(uv, z * 0.9995, tanXY);
  let v = -normalize(p);

  // Radius in metres, but never less than a few pixels nor more than the cache likes.
  let pxPerMetre = frame.right.w / z;
  let radiusPx = clamp(frame.aoRadius * pxPerMetre, 6.0, 110.0);
  let radius = radiusPx / pxPerMetre;
  let noise = tile(id.xy);

  let slices = u32(frame.effort.z);
  // Where this neighbourhood was in the previous picture.
  let gathers = (frame.flags & FF_BOUNCE) != 0u;
  let p0 = worldAt(pixelNdc(vec2f(full) + frame.depthSample.xy), z);
  let before = frame.lastView * vec4f(p0, 1.0);
  let shift = (vec2f(before.x, -before.y) / max(before.w, 1e-6) * 0.5 + 0.5 - uv) * frame.viewport.xy;
  var light = vec3f(0.0);
  var visible = 0.0;
  for (var s = 0u; s < slices; s++) {
    let phi = (f32(s) + noise.x) * PI / f32(slices);
    let dir = vec3f(cos(phi), sin(phi), 0.0);
    let ortho = dir - dot(dir, v) * v;
    let axis = normalize(cross(dir, v));
    let projected = n - axis * dot(n, axis);
    let weight = max(length(projected), 1e-5);
    let sgn = select(-1.0, 1.0, dot(ortho, projected) >= 0.0);
    let gamma = sgn * acos(clamp(dot(projected, v) / weight, -1.0, 1.0));
    var h = vec2f(cos(gamma + 0.5 * PI), cos(gamma - 0.5 * PI));
    let low = h;
    let sinG = sin(gamma);
    let cosG = cos(gamma);
    for (var side = 0u; side < 2u; side++) {
      let sd = select(-1.0, 1.0, side == 0u);
      var open = arcTo(sd * acos(clamp(h[side], -1.0, 1.0)), gamma, sinG, cosG);
      for (var i = 0u; i < STEPS; i++) {
        let t = (f32(i) + noise.y) / f32(STEPS);
        let px = sd * vec2f(dir.x, -dir.y) * max(t * t * radiusPx, 1.5 + f32(i));
        let at = vec2f(full) + 0.5 + px;
        if (any(at < vec2f(0.0)) || any(at >= frame.viewport.xy)) { break; }
        let sz = textureLoad(depth, vec2u(at), 0).r;
        let d = viewAt((floor(at) + frame.depthSample.xy) * frame.viewport.zw, sz, tanXY) - p;
        let len = max(length(d), 1e-6);
        // Fade distant occluders to the hemisphere limit instead of cutting them off.
        let fall = saturate(1.6 - 1.6 * len / radius);
        let horizon = mix(low[side], dot(d / len, v), fall);
        if (horizon <= h[side]) { continue; }
        h[side] = horizon;
        if (!gathers) { continue; }
        let still = arcTo(sd * acos(clamp(horizon, -1.0, 1.0)), gamma, sinG, cosG);
        // What is seen from here may be the far side of the thing. That has the same colour, but is lit by the sky alone.
        let facing = -dot(textureLoad(normals, vec2u(at), 0).xyz, frame.right.xyz / tanXY.x * d.x + frame.up.xyz / tanXY.y * d.y + frame.forward.xyz * d.z) / len;
        light += (open - still) * weight * mix(0.3, 1.0, smoothstep(0.0, 0.25, facing)) * pictureAt(at + shift);
        open = still;
      }
    }
    let h0 = -acos(clamp(h[1], -1.0, 1.0));
    let h1 = acos(clamp(h[0], -1.0, 1.0));
    visible += weight * (arcTo(h0, gamma, sinG, cosG) + arcTo(h1, gamma, sinG, cosG));
  }
  light /= f32(slices);
  if (gathers && onGround(p0, wn, z)) {
    // On the ground everything is added up here, as a difference to the open sheet: ground.wgsl only has to add it.
    light *= frame.ground.rgb / (frame.sunColor.rgb * frame.sun.y + frame.sky.rgb);
    if (frame.effort.w > 0.0) { light += mirrored(p, tanXY, id.xy, shift); }
  }
  // One slice alone may see more than all of the sky and the next one less, so nothing is cut off before the blur has averaged them.
  textureStore(outAo, id.xy, vec4f(light, visible / f32(slices)));
}
