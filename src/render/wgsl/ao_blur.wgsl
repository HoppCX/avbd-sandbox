// Averages the 4x4 sampling tile of ao.wgsl. The 1/2 1 1 1 1/2 window is a box exactly four pixels wide, so the pattern
// cancels completely on flat surfaces, and the plane test keeps occlusion from bleeding across edges.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var ao: texture_2d<f32>;
@group(0) @binding(2) var normals: texture_2d<f32>;
@group(0) @binding(3) var depth: texture_2d<f32>;
@group(0) @binding(4) var outAo: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i((vec2u(frame.viewport.xy) + 1u) / 2u);
  let at = vec2i(id.xy);
  if (any(at >= size) || !inRegion(at.x * 2)) { return; }
  let last = vec2i(frame.viewport.xy) - 1;
  let z = textureLoad(depth, min(at * 2, last), 0).r;
  let n = textureLoad(normals, min(at * 2, last), 0).xyz;
  let p = worldAt(pixelNdc(vec2f(at) * 2.0 + frame.depthSample.xy), z);
  let tolerance = 0.012 * z + 0.05 * frame.aoRadius;
  var sum = vec4f(0.0);
  var total = 0.0;
  for (var y = -2; y <= 2; y++) {
    for (var x = -2; x <= 2; x++) {
      let o = at + vec2i(x, y);
      if (any(o < vec2i(0)) || any(o >= size)) { continue; }
      let q = worldAt(pixelNdc(vec2f(o) * 2.0 + frame.depthSample.xy), textureLoad(depth, min(o * 2, last), 0).r);
      let box = select(1.0, 0.5, abs(x) == 2) * select(1.0, 0.5, abs(y) == 2);
      let w = box * saturate(1.0 - abs(dot(n, q - p)) / tolerance) + 1e-5 * box;
      sum += textureLoad(ao, o, 0) * w;
      total += w;
    }
  }
  textureStore(outAo, at, min(sum / total, vec4f(vec3f(4.0), 1.0)));
}
