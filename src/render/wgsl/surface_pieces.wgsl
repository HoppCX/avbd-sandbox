// The pieces of torn cloth, as skin_pieces.wgsl cut them.
#import "render/surface"
#import "render/piece"

@group(3) @binding(3) var<storage, read> pieces: array<PieceVertex>;

@vertex fn pieceDepth(@builtin(vertex_index) vid: u32) -> @builtin(position) @invariant vec4f {
  return frame.views[slot.view] * vec4f(pieces[vid].p, 1.0);
}

/// `alive` is the list of all triangles here.
@vertex fn pieceLit(@builtin(vertex_index) vid: u32) -> Varyings {
  let piece = pieces[vid];
  let first = triangleOfCode(piece.code) * 3u;
  let at = weightsOfCode(piece.code);
  var out: Varyings;
  out.pos = piece.p;
  out.clip = frame.views[slot.view] * vec4f(piece.p, 1.0);
  out.corners = vec3u(alive[first], alive[first + 1u], alive[first + 2u]);
  // The pattern goes on as on whole cloth; everything else is that of the corners which the piece hangs on.
  out.bary = holdersOfCode(piece.code);
  for (var k = 0u; k < 3u; k++) {
    out.uv += uvs[first + k] * at[k];
    out.normal += normalOf(out.corners[k]) * out.bary[k];
    out.info += bodyInfo[out.corners[k]] * out.bary[k];
  }
  return out;
}
