// A tile needs its shadows filtered when it or a neighbour contains an edge. Output: z = widest penumbra nearby in pixels, 0 = nothing to do.
@group(0) @binding(0) var tiles: texture_2d<f32>;
@group(0) @binding(1) var outTiles: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(tiles);
  if (any(id.xy >= size)) { return; }
  var merged = vec3f(2.0, -1.0, 0.0);
  for (var i = 0; i < 9; i++) {
    let t = textureLoad(tiles, clamp(vec2i(id.xy) + vec2i(i % 3, i / 3) - 1, vec2i(0), vec2i(size) - 1), 0).xyz;
    merged = vec3f(min(merged.x, t.x), max(merged.yz, t.yz));
  }
  let edge = merged.y - merged.x > 0.004;
  textureStore(outTiles, id.xy, vec4f(merged.xy, select(0.0, max(merged.z, 0.01), edge), 0.0));
}
