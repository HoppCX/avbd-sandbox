// The tagged prepass for the pieces of torn cloth.
#import "render/surface_pieces"

struct Tagged { @builtin(position) @invariant clip: vec4f, @location(0) @interpolate(flat) key: u32 }

@vertex fn pieceTagged(@builtin(vertex_index) vid: u32) -> Tagged {
  let piece = pieces[vid];
  // Bits 29 and 30: the corner it hangs on, from one, see PIECE_SHIFT in trace_drawn.wgsl.
  let key = 0x80000000u | ((cornerOfCode(piece.code) + 1u) << 29u) | (surface.firstTriangle + triangleOfCode(piece.code));
  return Tagged(frame.views[slot.view] * vec4f(piece.p, 1.0), key);
}
@fragment fn tag(t: Tagged) -> @location(0) vec2u { return vec2u(t.key & 0xffffu, t.key >> 16u); }
