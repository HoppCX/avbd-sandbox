// Merges the new rays into each pixel's running averages, and notes where shadows have edges.
//
// An average may only be as old as the light it describes. The rays report how fast anything near them moves, and that sets how
// many earlier rays still count (trace_history.wgsl). A shadow that moves quickly is also held to what its surroundings
// show right now, so it does not drag a trail behind it.
#import "render/trace_drawn"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
@group(0) @binding(2) var guide: texture_2d<u32>;
@group(0) @binding(3) var carried: texture_2d<f32>;
@group(0) @binding(4) var rays: texture_2d<f32>;
@group(0) @binding(5) var outLight: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var outTiles: texture_storage_2d<rgba16float, write>;

#import "render/trace_history"

/// Per pixel of the tile: smallest and largest sun, blur in pixels.
var<workgroup> cells: array<vec3f, 64>;

/// Mean and deviation of the new sun rays around a pixel that hit the same surface; z = how many.
fn surroundings(at: vec2i, key: u32) -> vec3f {
  let top = vec2i(frame.viewport.xy) - 1;
  var sum = vec3f(0.0);
  for (var y = -3; y <= 3; y++) {
    for (var x = -3; x <= 3; x++) {
      let o = clamp(at + vec2i(x, y), vec2i(0), top);
      let r = textureLoad(rays, o, 0).r;
      if (r < 0.0 || textureLoad(guide, o, 0).y != key) { continue; }
      sum += vec3f(r, r * r, 1.0);
    }
  }
  if (sum.z == 0.0) { return sum; }
  let mean = sum.x / sum.z;
  return vec3f(mean, sqrt(max(sum.y / sum.z - mean * mean, 0.0)), sum.z);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(workgroup_id) tile: vec3u, @builtin(local_invocation_index) lane: u32) {
  let at = vec2i(id.xy);
  let size = vec2i(frame.viewport.xy);
  cells[lane] = vec3f(2.0, -1.0, 0.0);
  if (all(at < size)) {
    let g = textureLoad(guide, at, 0);
    var light = textureLoad(carried, at, 0);
    if (g.y != KEY_SKY) {
      let footprint = bitcast<f32>(g.x) / frame.right.w;
      let sent = textureLoad(rays, at, 0);
      // Only one pixel in four may have sent rays; its neighbours are warned with it.
      var motion = 0.0;
      for (var i = 0; i < 9; i++) {
        motion = max(motion, textureLoad(rays, clamp(at + vec2i(i % 3, i / 3) - 1, vec2i(0), size - 1), 0).a);
      }
      let fresh = light.zw < vec2f(0.5);
      light.z = min(light.z, sunMemory(footprint, motion));
      light.w = min(light.w, skyMemory(motion));
      // Just behind a moving shadow no ray meets the mover any more, but the average is still short and partly stale.
      if ((motion > 0.5 * footprint || light.z < 8.0) && !fresh.x) {
        let near = surroundings(at, g.y);
        if (near.z > 5.5) { light.x = clamp(light.x, near.x - near.y, near.x + near.y); }
      }
      if (sent.r >= 0.0) {
        let n = select(1.0, f32(FRESH_SUN_RAYS), fresh.x);
        light.x = mix(light.x, sent.r, n / (light.z + n));
        light.z = min(light.z + n, 255.0);
      }
      if (sent.g >= 0.0) {
        let n = select(1.0, f32(FRESH_SKY_RAYS), fresh.y);
        light.y = mix(light.y, sent.g, n / (light.w + n));
        light.w = min(light.w + n, 255.0);
      }
      // Where something passes by at speed, a shadow may arrive any moment. That counts as an edge.
      let expect = select(0.0, 1.0, motion > 2.0 * footprint);
      if (light.z > 0.5) { cells[lane] = vec3f(light.x - expect, light.x, sent.b * frame.sun.w / footprint); }
    }
    textureStore(outLight, at, light);
  }
  workgroupBarrier();
  if (lane != 0u) { return; }
  var merged = cells[0];
  for (var i = 1u; i < 64u; i++) { merged = vec3f(min(merged.x, cells[i].x), max(merged.yz, cells[i].yz)); }
  textureStore(outTiles, tile.xy, vec4f(merged, 0.0));
}
