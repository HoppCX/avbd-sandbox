// Prepares deformable surfaces: interpolated vertex positions, smooth normals and a triangle list without the torn ones.
// Normals are accumulated in fixed point, because WGSL has no float atomics: each triangle adds its unit normal weighted by
// the corner angle, which is independent of how the mesh was cut into triangles.
#import "render/common"
#import "render/reveal"

struct SurfaceInfo { triangleCount: u32, hasTears: u32, _p0: u32, _p1: u32 }

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> posesPrev: array<Pose>;
@group(0) @binding(2) var<storage, read> posesCurr: array<Pose>;
@group(0) @binding(3) var<storage, read_write> positions: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> normals: array<atomic<i32>>;   // 4 per body, the last one unused

@group(1) @binding(0) var<uniform> info: SurfaceInfo;
@group(1) @binding(1) var<storage, read> triangles: array<u32>;
@group(1) @binding(2) var<storage, read> tears: array<u32>;
@group(1) @binding(3) var<storage, read> springs: array<Spring>;
@group(1) @binding(4) var<storage, read_write> alive: array<u32>;   // three body indices per triangle; NONE when torn

const FIXED: f32 = 1048576.0;

@compute @workgroup_size(64)
fn place(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&positions)) { return; }
  var p = mix(posesPrev[i].p.xyz, posesCurr[i].p.xyz, frame.alpha);
  var size = 1.0;
  if (revealing()) {
    let a = arrivalAt(p, 0.5);
    p = liftedBy(p, a);
    size = a.size;
  }
  positions[i] = vec4f(p, size);   // w = 0: not there yet
  for (var k = 0u; k < 3u; k++) { atomicStore(&normals[i * 4u + k], 0); }
}

fn isBroken(spring: u32) -> bool { return spring != NONE && (springs[spring].flags & SF_BROKEN) != 0u; }

fn addNormal(body: u32, n: vec3f) {
  let v = vec3i(round(n * FIXED));
  atomicAdd(&normals[body * 4u], v.x);
  atomicAdd(&normals[body * 4u + 1u], v.y);
  atomicAdd(&normals[body * 4u + 2u], v.z);
}

fn cornerAngle(a: vec3f, b: vec3f) -> f32 {
  return acos(clamp(dot(a, b) / max(length(a) * length(b), 1e-20), -1.0, 1.0));
}

@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) id: vec3u) {
  let t = id.x * 3u;
  if (id.x >= info.triangleCount) { return; }
  let v = vec3u(triangles[t], triangles[t + 1u], triangles[t + 2u]);
  if (info.hasTears != 0u && (isBroken(tears[t]) || isBroken(tears[t + 1u]) || isBroken(tears[t + 2u]))) {
    alive[t] = NONE; alive[t + 1u] = NONE; alive[t + 2u] = NONE;
    return;
  }
  if (min(positions[v.x].w, min(positions[v.y].w, positions[v.z].w)) <= 0.0) {
    alive[t] = NONE; alive[t + 1u] = NONE; alive[t + 2u] = NONE;
    return;
  }
  alive[t] = v.x; alive[t + 1u] = v.y; alive[t + 2u] = v.z;
  let a = positions[v.x].xyz; let b = positions[v.y].xyz; let c = positions[v.z].xyz;
  let n = cross(b - a, c - a);
  let len = length(n);
  if (len < 1e-14) { return; }
  let u = n / len;
  addNormal(v.x, u * cornerAngle(b - a, c - a));
  addNormal(v.y, u * cornerAngle(c - b, a - b));
  addNormal(v.z, u * cornerAngle(a - c, b - c));
}
