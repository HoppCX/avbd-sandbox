// The geometry that rays see in the traced lighting mode: one record per thing on screen, exactly where it is drawn this frame.
//
// Rays do not test the colliders themselves. A wheel may collide as a sphere and be drawn as a cylinder, a ring collides as
// eight capsules, a decoration does not collide at all; tracing colliders would cast shadows nobody can explain. So the
// physics tree provides the hierarchy, and its leaves point at these records (see trace_match.wgsl).
//
// Records are addressed by their source: visual instances first, then springs, then the triangles of all surfaces, then one
// record that is always empty. The previous frame's records are kept: they give motion vectors and tell what moved.
#import "render/common"
#import "render/trace_frame"

/// Besides the MESH_* codes. A sheet stops light from both sides. A facet belongs to a closed skin wound counter-clockwise seen
/// from outside, and only stops rays that enter: just like the solids, a skin never shades itself through its own inside.
const KIND_SHEET: u32 = 8u;
const KIND_FACET: u32 = 9u;
const KIND_NONE: u32 = 15u;

struct Drawn {
  a: vec3f,                // centre, or first corner
  kind: u32,               // low 4 bits: MESH_* or KIND_*; triangles: 28-bit normal of the first corner above
  b: vec3f,                // rotation xyz, or second corner
  bw: u32,                 // rotation w (bits of an f32), or normal of the second corner
  c: vec3f,                // dimensions as in Inst, or third corner
  cw: u32,                 // unused, or normal of the third corner
}

const TF_RESET: u32 = 1u;      // nothing from the previous frame is usable
const TF_SUN: u32 = 2u;
const TF_AO: u32 = 4u;
const TF_GROUND: u32 = 8u;

/// Keys that tell surfaces apart in the prepass. Instances follow from KEY_INSTANCE on, by source. All triangles count as one
/// surface once their own numbers have served their purpose.
const KEY_SKY: u32 = 0u;
const KEY_GROUND: u32 = 1u;
const KEY_INSTANCE: u32 = 2u;
const KEY_TRIANGLE: u32 = 0x80000000u;
/// Two bits of keys and sources: for a piece of torn cloth the corner of the triangle that it hangs on, counted from one.
const PIECE_SHIFT: u32 = 29u;
const RECORD_MASK: u32 = 0x1fffffffu;
fn pieceOf(source: u32) -> u32 { return (source >> PIECE_SHIFT) & 3u; }

fn kindOf(d: Drawn) -> u32 { return d.kind & 15u; }
fn isTriangle(kind: u32) -> bool { return kind == KIND_SHEET || kind == KIND_FACET; }
fn rotationOf(d: Drawn) -> vec4f { return vec4f(d.b, bitcast<f32>(d.bw)); }

/// Octahedral, 14 bits per axis.
fn packNormal(n: vec3f) -> u32 {
  let p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));
  let o = select((1.0 - abs(p.yx)) * select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0)), p, n.z >= 0.0);
  let q = vec2u(round(saturate(o * 0.5 + 0.5) * 16383.0));
  return q.x | (q.y << 14u);
}
fn unpackNormal(bits: u32) -> vec3f {
  let o = vec2f(vec2u(bits, bits >> 14u) & vec2u(16383u)) / 16383.0 * 2.0 - 1.0;
  let z = 1.0 - abs(o.x) - abs(o.y);
  let p = select((1.0 - abs(o.yx)) * select(vec2f(-1.0), vec2f(1.0), o >= vec2f(0.0)), o, z >= 0.0);
  return normalize(vec3f(p, z));
}

/// Corner of a triangle, and the smooth normal there.
fn cornerOf(d: Drawn, k: u32) -> vec3f { return select(select(d.c, d.b, k == 1u), d.a, k == 0u); }
fn cornerNormalOf(d: Drawn, k: u32) -> vec3f { return unpackNormal(select(select(d.cw, d.bw, k == 1u), d.kind >> 4u, k == 0u)); }

/// Barycentric weights of the point of the triangle's plane closest to p.
fn barycentric(d: Drawn, p: vec3f) -> vec3f {
  let e1 = d.b - d.a;
  let e2 = d.c - d.a;
  let r = p - d.a;
  let g = vec3f(dot(e1, e1), dot(e1, e2), dot(e2, e2));
  let s = vec2f(dot(r, e1), dot(r, e2));
  let det = max(g.x * g.z - g.y * g.y, 1e-30);
  let u = (g.z * s.x - g.y * s.y) / det;
  let v = (g.x * s.y - g.y * s.x) / det;
  return vec3f(1.0 - u - v, u, v);
}
