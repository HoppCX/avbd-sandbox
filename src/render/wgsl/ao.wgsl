// Ground-truth ambient occlusion (Jimenez, Wu, Pesce, Jarabo 2016) at half resolution: for each of one or two screen-space slices,
// find the horizons on both sides and integrate the cosine-weighted visible arc between them in closed form.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var depth: texture_2d<f32>;
@group(0) @binding(2) var normals: texture_2d<f32>;
@group(0) @binding(3) var outAo: texture_storage_2d<rgba16float, write>;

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

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(frame.viewport.xy);
  let half = (size + 1u) / 2u;
  if (any(id.xy >= half)) { return; }
  let full = min(id.xy * 2u, size - 1u);
  let z = textureLoad(depth, full, 0).r;
  if (z > frame.pool.w * 1.5) { textureStore(outAo, id.xy, vec4f(1.0, 0.0, z, 0.0)); return; }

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
    for (var side = 0u; side < 2u; side++) {
      let sd = select(-1.0, 1.0, side == 0u);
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
        h[side] = max(h[side], mix(low[side], dot(d / len, v), fall));
      }
    }
    let h0 = -acos(clamp(h[1], -1.0, 1.0));
    let h1 = acos(clamp(h[0], -1.0, 1.0));
    let sinG = sin(gamma);
    let arc = (cos(gamma) + 2.0 * h0 * sinG - cos(2.0 * h0 - gamma)) + (cos(gamma) + 2.0 * h1 * sinG - cos(2.0 * h1 - gamma));
    visible += weight * 0.25 * arc;
  }
  // One slice alone may see more than all of the sky and the next one less, so nothing is cut off before the blur has averaged them.
  textureStore(outAo, id.xy, vec4f(visible / f32(slices), 0.0, z, 0.0));
}
