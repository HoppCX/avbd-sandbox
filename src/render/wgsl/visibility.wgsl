// Final light visibility per pixel, the only lighting input of the main pass besides the uniforms:
//   r = share of the key light that arrives, g = ambient visibility, b = view depth of the sample they belong to, a = 0 as normals
//   derived from depth are too rough at edges to match fragments by.
// Shadow noise is averaged over its 4x4 tile; half-resolution occlusion is upsampled by depth agreement.
// A ray-traced source only has to write the two input textures (see VisibilitySource in visibility.ts).
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var depth: texture_2d<f32>;
@group(0) @binding(2) var normals: texture_2d<f32>;
@group(0) @binding(3) var shadow: texture_2d<f32>;
@group(0) @binding(4) var ao: texture_2d<f32>;
@group(0) @binding(5) var outVisibility: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(frame.viewport.xy);
  let at = vec2i(id.xy);
  if (any(at >= size)) { return; }
  let z = textureLoad(depth, at, 0).r;
  let n = textureLoad(normals, at, 0).xyz;
  let p = worldAt(pixelNdc(vec2f(at) + frame.depthSample.xy), z);
  let slack = 0.004 * z + 1e-4;

  var lit = 1.0;
  if ((frame.flags & FF_SHADOWS) != 0u) {
    var sum = 0.0;
    var total = 0.0;
    for (var y = -2; y <= 2; y++) {
      for (var x = -2; x <= 2; x++) {
        let o = at + vec2i(x, y);
        if (any(o < vec2i(0)) || any(o >= size)) { continue; }
        let s = textureLoad(shadow, o, 0);
        let q = worldAt(pixelNdc(vec2f(o) + frame.depthSample.xy), s.b);
        let box = select(1.0, 0.5, abs(x) == 2) * select(1.0, 0.5, abs(y) == 2);
        // Coplanar neighbours only, and not across a crease: its two sides see the light differently.
        let flat = step(0.9, dot(n, textureLoad(normals, o, 0).xyz));
        let w = box * (saturate(1.0 - abs(dot(n, q - p)) / slack) * flat + 1e-5);
        sum += s.r * w;
        total += w;
      }
    }
    lit = sum / total;
  }

  var open = 1.0;
  if ((frame.flags & FF_AO) != 0u) {
    let halfSize = (size + 1) / 2;
    let base = (vec2f(at) - 0.0) * 0.5;
    let corner = vec2i(floor(base));
    let f = fract(base);
    var sum = 0.0;
    var total = 0.0;
    for (var i = 0; i < 4; i++) {
      let o = vec2i(i & 1, i >> 1);
      let s = textureLoad(ao, clamp(corner + o, vec2i(0), halfSize - 1), 0);
      let bilinear = select(1.0 - f.x, f.x, o.x == 1) * select(1.0 - f.y, f.y, o.y == 1);
      let q = worldAt(pixelNdc(vec2f((corner + o) * 2) + frame.depthSample.xy), s.b);
      let w = (bilinear + 0.02) / (0.05 * slack + abs(dot(n, q - p)));
      sum += s.r * w;
      total += w;
    }
    open = sum / total;
  }
  textureStore(outVisibility, at, vec4f(lit, open, z, 0.0));
}
