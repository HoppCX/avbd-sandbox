// Copies the live triangles of one cloth or soft-body skin into the records that rays test.
#import "render/trace_drawn"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
#import "render/trace_boxes"
@group(0) @binding(5) var<storage, read> positions: array<vec4f>;
@group(0) @binding(6) var<storage, read> normals: array<vec4i>;

/// Triangles are no hulls.
fn hullExtent(d: Drawn) -> Extent { return Extent(d.a, d.a); }

struct Sheet { firstTriangle: u32, triangleCount: u32, kind: u32, _p: u32 }
@group(1) @binding(0) var<uniform> sheet: Sheet;
@group(1) @binding(1) var<storage, read> alive: array<u32>;

fn cornerNormal(body: u32) -> u32 {
  let n = vec3f(normals[body].xyz);
  return packNormal(n / max(length(n), 1.0) + vec3f(0.0, 1e-9, 0.0));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= sheet.triangleCount) { return; }
  let source = trace.triangleBase + sheet.firstTriangle + i;
  let v = vec3u(alive[i * 3u], alive[i * 3u + 1u], alive[i * 3u + 2u]);
  if (v.x == NONE) {
    place(source, Drawn(vec3f(0.0), KIND_NONE, vec3f(0.0), 0u, vec3f(0.0), 0u));
    return;
  }
  place(source, Drawn(positions[v.x].xyz, sheet.kind | (cornerNormal(v.x) << 4u), positions[v.y].xyz, cornerNormal(v.y),
    positions[v.z].xyz, cornerNormal(v.z)));
}
