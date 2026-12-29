// Records for torn triangles. One that has lost a single thread stops rays as if it were whole, unless it is far open; of one whose corner has gone,
// what is left between the other two. The pieces themselves are several, too many for a record each, but where they are drawn, their light is found
// with the corners and normals that all of these records hold.
#import "render/trace_drawn"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
#import "render/trace_boxes"
@group(0) @binding(5) var<storage, read> positions: array<vec4f>;
@group(0) @binding(6) var<storage, read> normals: array<vec4i>;

/// Triangles are no hulls.
fn hullExtent(d: Drawn) -> Extent { return Extent(d.a, d.a); }

#import "render/piece"
struct Sheet { firstTriangle: u32, triangleCount: u32, kind: u32, _p: u32 }
@group(1) @binding(0) var<uniform> sheet: Sheet;
@group(1) @binding(1) var<storage, read> triangles: array<u32>;
@group(1) @binding(2) var<storage, read> torn: TornList;

fn normalOf(body: u32) -> vec3f {
  let n = vec3f(normals[body].xyz);
  return n / max(length(n), 1.0) + vec3f(0.0, 1e-9, 0.0);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= torn.count) { return; }
  let item = torn.list[id.x];
  let t = item & ((1u << BROKEN_SHIFT) - 1u);
  let broken = item >> BROKEN_SHIFT;
  let v = vec3u(triangles[t * 3u], triangles[t * 3u + 1u], triangles[t * 3u + 2u]);
  var p = array(positions[v.x].xyz, positions[v.y].xyz, positions[v.z].xyz);
  var n = array(normalOf(v.x), normalOf(v.y), normalOf(v.z));
  let length_ = vec3f(distance(p[0], p[1]), distance(p[1], p[2]), distance(p[2], p[0]));
  var kind = KIND_NONE;
  if (countOneBits(broken) == 1u) {
    let gap = dot(length_, vec3f(vec3u(broken) == vec3u(1u, 2u, 4u)));
    if (gap < 0.85 * (length_.x + length_.y + length_.z - gap)) { kind = sheet.kind; }
  } else if (countOneBits(broken) == 2u) {
    let i = firstTrailingBit(~broken & 7u);
    let j = (i + 1u) % 3u;
    let inwards = cross(normalize(n[i] + n[j]), p[j] - p[i]);
    p[(i + 2u) % 3u] = 0.5 * (p[i] + p[j]) + 0.35 * inwards;
    kind = sheet.kind;
  }
  place(trace.triangleBase + sheet.firstTriangle + t, Drawn(p[0], kind | (packNormal(n[0]) << 4u), p[1], packNormal(n[1]), p[2], packNormal(n[2])));
}
