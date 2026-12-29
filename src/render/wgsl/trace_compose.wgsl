// Final visibility of the traced mode, in the layout every lit shader expects (see visibility.wgsl).
#import "render/trace_drawn"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
@group(0) @binding(2) var guide: texture_2d<u32>;
@group(0) @binding(3) var normals: texture_2d<f32>;
@group(0) @binding(4) var light: texture_2d<f32>;
@group(0) @binding(5) var sun: texture_2d<f32>;
@group(0) @binding(6) var sky: texture_2d<f32>;
@group(0) @binding(7) var outVisibility: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(frame.viewport.xy);
  let at = vec2i(id.xy);
  if (any(at >= size)) { return; }
  let g = textureLoad(guide, at, 0);
  let z = bitcast<f32>(g.x);
  if (g.y == KEY_SKY) { textureStore(outVisibility, at, vec4f(1.0, 1.0, z, 0.0)); return; }
  let n = textureLoad(normals, at, 0).xyz;
  var lit = 1.0;
  if ((trace.flags & TF_SUN) != 0u) { lit = textureLoad(sun, at, 0).r; }
  var open = 1.0;
  if ((trace.flags & TF_AO) != 0u) {
    let own = textureLoad(light, at, 0);
    let p = worldAt(pixelNdc(vec2f(at) + frame.depthSample.xy), z);
    let slack = 0.7 * z / frame.right.w + 1e-4;
    let half = (size + 1) / 2;
    let base = vec2f(at) * 0.5;
    let f = fract(base);
    // The pixel's own rays keep it from being left alone at an edge where no block shows its surface.
    var total = 0.02 * own.w;
    var sum = own.y * total;
    for (var i = 0; i < 4; i++) {
      let o = vec2i(i & 1, i >> 1);
      let block = min(vec2i(base) + o, half - 1);
      let pixel = min(block * 2, size - 1);
      let other = textureLoad(guide, pixel, 0);
      if (other.y == KEY_SKY) { continue; }
      let q = worldAt(pixelNdc(vec2f(pixel) + frame.depthSample.xy), bitcast<f32>(other.x));
      let bilinear = select(1.0 - f.x, f.x, o.x == 1) * select(1.0 - f.y, f.y, o.y == 1);
      let facing = saturate(dot(n, textureLoad(normals, pixel, 0).xyz) * 5.0 - 4.0);
      let s = textureLoad(sky, block, 0);
      let w = (bilinear + 0.02) * facing * saturate(2.0 - abs(dot(n, q - p)) / slack) * select(0.0, 1.0, s.y > 0.5);
      sum += s.x * w;
      total += w;
    }
    // Slivers between two edges fall through the grid of blocks. They ask the pixels next to them.
    if (total < 0.1) {
      for (var i = 0; i < 25; i++) {
        let o = clamp(at + vec2i(i % 5, i / 5) - 2, vec2i(0), size - 1);
        if (textureLoad(guide, o, 0).y != g.y || dot(n, textureLoad(normals, o, 0).xyz) < 0.9) { continue; }
        let s = textureLoad(light, o, 0);
        sum += s.y * s.w * 0.1;
        total += s.w * 0.1;
      }
    }
    // With enough rays of its own a pixel resolves the finest cracks, which half resolution cannot.
    open = mix(select(1.0, sum / total, total > 0.0), own.y, smoothstep(24.0, 160.0, own.w));
    // Rays see a deep crack as black, but some light always finds its way in from wall to wall.
    // No pow() here: a quotient of two equal sums may come out a hair above one, and the power of a negative number is NaN.
    let shut = 1.0 - open;
    open += 0.2 * shut * shut * shut;
  }
  textureStore(outVisibility, at, vec4f(lit, open, z, normalCode(n)));
}
