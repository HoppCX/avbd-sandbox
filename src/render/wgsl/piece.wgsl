/// Metres along the threads of a vertex for one unit of u and of v.
struct Threads { u: vec4f, v: vec4f }

/// In the list of torn triangles there is a bit from here on for each broken edge: first to second corner, second to third, third to first.
const BROKEN_SHIFT: u32 = 29u;
/// Torn of skin_sheet.wgsl, for those who only read it.
struct TornList { triangles: vec3u, count: u32, vertices: vec4u, pieces: vec4u, list: array<u32> }

/// A vertex of a piece of torn cloth.
struct PieceVertex { p: vec3f, code: u32 }

/// Where in its triangle it lies: at the corner whose share it belongs to, or half way from there to the next corner, the one before, or the middle
/// of the edge between those two.
const SELF: u32 = 0u;
const NEXT: u32 = 1u;
const LAST: u32 = 2u;
const FAR_SIDE: u32 = 3u;
/// Instead of a corner: the middle of an edge that still holds. Its first corner then stands in for the place. Never the first vertex of a triangle.
const HELD: u32 = 3u;

fn codeOf(triangle: u32, corner: u32, place: u32) -> u32 { return triangle | (corner << 28u) | (place << 30u); }
/// Set for the loose ends of threads along the border.
const LOOSE: u32 = 1u << 27u;
fn triangleOfCode(code: u32) -> u32 { return code & 0x7ffffffu; }
fn cornerOfCode(code: u32) -> u32 { return (code >> 28u) & 3u; }
/// Weights of the corners that carry it.
fn holdersOfCode(code: u32) -> vec3f {
  let a = cornerOfCode(code);
  let place = code >> 30u;
  if (a != HELD) { return vec3f(vec3u(0u, 1u, 2u) == vec3u(a)); }
  return 0.5 * vec3f(vec3u(0u, 1u, 2u) == vec3u(place)) + 0.5 * vec3f(vec3u(0u, 1u, 2u) == vec3u((place + 1u) % 3u));
}
/// Weights of the three corners there on the uncut triangle.
fn weightsOfCode(code: u32) -> vec3f {
  let a = cornerOfCode(code);
  let place = code >> 30u;
  var w = vec3f(0.0);
  if (a == HELD) { return holdersOfCode(code); }
  w[a] = select(0.5, 1.0, place == SELF);
  if (place == NEXT) { w[(a + 1u) % 3u] = 0.5; }
  if (place == LAST) { w[(a + 2u) % 3u] = 0.5; }
  if (place == FAR_SIDE) { w = vec3f(0.5); w[a] = 0.0; }
  return w;
}
