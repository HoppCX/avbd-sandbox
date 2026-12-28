// The caster closest to the light in every block of 32 x 32 texels of the cascades, measured from level ground (shadow_plane.wgsl). Where
// nothing in reach is closer to the light than the receiver, shadow.wgsl need not look any further.
#import "render/common"
#import "render/shadow_plane"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var shadowMap: texture_depth_2d_array;
@group(0) @binding(2) var shadowNearest: sampler;
@group(0) @binding(3) var outCoarse: texture_storage_2d_array<r32float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(outCoarse))) { return; }
  let c = id.z;
  let range = frame.cascades[c].z;
  var nearest = 1e9;
  for (var y = 0u; y < BLOCK; y += 2u) {
    for (var x = 0u; x < BLOCK; x += 2u) {
      let corner = vec2f(id.xy * BLOCK + vec2u(x, y)) + 1.0;
      let stored = textureGather(shadowMap, shadowNearest, corner / frame.shadowRes, c);
      // The plane at the four texels, in gather order: (0,1) (1,1) (1,0) (0,0).
      let middle = levelled(c, corner);
      let across = levelled(c, corner + vec2f(0.5, 0.0)) - middle;
      let down = levelled(c, corner + vec2f(0.0, 0.5)) - middle;
      let above = stored * range - (middle + vec4f(down - across, down + across, across - down, -across - down));
      nearest = min(nearest, min(min(above.x, above.y), min(above.z, above.w)));
    }
  }
  textureStore(outCoarse, id.xy, c, vec4f(nearest));
}
