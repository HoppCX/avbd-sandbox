// The tagged prepass for cloth and soft-body skins.
#import "render/surface"

struct Tagged { @builtin(position) @invariant clip: vec4f, @location(0) @interpolate(flat) key: u32 }

@vertex fn surfaceTagged(@builtin(vertex_index) vid: u32) -> Tagged {
  let body = alive[vid];
  let key = 0x80000000u | (surface.firstTriangle + vid / 3u);
  if (body == NONE) { return Tagged(TORN, key); }
  return Tagged(frame.views[slot.view] * vec4f(positions[body].xyz, 1.0), key);
}
@fragment fn tag(t: Tagged) -> @location(0) vec2u { return vec2u(t.key & 0xffffu, t.key >> 16u); }
