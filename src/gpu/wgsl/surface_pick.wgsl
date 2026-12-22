#import "types"
#import "math"
// A ray against the triangles of cloth and soft bodies. Their vertices are small spheres with gaps between them, which a ray
// would slip through. Two dispatches: `nearest` finds the smallest distance, `winner` reports the triangle that has it.

struct Query { o: vec3f, tMax: f32, d: vec3f, _p: f32 }
struct Sheet { triangleCount: u32, tears: u32 }
struct Best {
  t: atomic<u32>,          // bits of a positive f32, which order like the numbers themselves
  claimed: atomic<u32>,
  body: u32,
  _p: u32,
  normal: vec3f,
  _p1: f32,
  local: vec3f,
  _p2: f32,
}

@group(0) @binding(0) var<uniform> query: Query;
@group(0) @binding(1) var<uniform> sheet: Sheet;
@group(0) @binding(2) var<storage, read> triangles: array<u32>;
@group(0) @binding(3) var<storage, read> tearSprings: array<u32>;
@group(0) @binding(4) var<storage, read> springs: array<Spring>;
@group(0) @binding(5) var<storage, read> poses: array<Pose>;
@group(0) @binding(6) var<storage, read_write> best: Best;

struct Hit { t: f32, bary: vec3f, normal: vec3f }

fn torn(at: u32) -> bool {
  if (sheet.tears == 0u) { return false; }
  for (var k = 0u; k < 3u; k++) {
    let s = tearSprings[at + k];
    if (s != NONE && (springs[s].flags & SF_BROKEN) != 0u) { return true; }
  }
  return false;
}

/// Moeller and Trumbore's test, from both sides. t < 0 is a miss.
fn trace(triangle: u32) -> Hit {
  let miss = Hit(-1.0, vec3f(0.0), vec3f(0.0));
  let at = triangle * 3u;
  if (triangle >= sheet.triangleCount || torn(at)) { return miss; }
  let a = poses[triangles[at]].p.xyz;
  let e1 = poses[triangles[at + 1u]].p.xyz - a;
  let e2 = poses[triangles[at + 2u]].p.xyz - a;
  let h = cross(query.d, e2);
  let det = dot(e1, h);
  if (abs(det) < 1e-14) { return miss; }
  let s = query.o - a;
  let u = dot(s, h) / det;
  let q = cross(s, e1);
  let v = dot(query.d, q) / det;
  let t = dot(e2, q) / det;
  if (min(u, v) < 0.0 || u + v > 1.0 || t <= 0.0 || t >= query.tMax) { return miss; }
  let n = normalize(cross(e1, e2));
  return Hit(t, vec3f(1.0 - u - v, u, v), select(n, -n, dot(n, query.d) > 0.0));
}

@compute @workgroup_size(64)
fn nearest(@builtin(global_invocation_id) gid: vec3u) {
  let hit = trace(gid.x);
  if (hit.t > 0.0) { atomicMin(&best.t, bitcast<u32>(hit.t)); }
}

@compute @workgroup_size(64)
fn winner(@builtin(global_invocation_id) gid: vec3u) {
  let hit = trace(gid.x);
  // Neighbours sharing an edge can tie; the first to claim the answer writes all of it.
  if (hit.t <= 0.0 || bitcast<u32>(hit.t) != atomicLoad(&best.t) || atomicAdd(&best.claimed, 1u) != 0u) { return; }
  let corner = select(select(2u, 1u, hit.bary.y >= hit.bary.z), 0u, hit.bary.x >= max(hit.bary.y, hit.bary.z));
  let body = triangles[gid.x * 3u + corner];
  best.body = body;
  best.normal = hit.normal;
  best.local = qrotInv(poses[body].q, query.o + hit.t * query.d - poses[body].p.xyz);
}
