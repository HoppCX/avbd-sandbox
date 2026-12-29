// Prepares deformable surfaces: interpolated vertex positions, smooth normals and a triangle list without the torn ones, which go on a list of
// their own for skin_torn.wgsl.
// Normals are accumulated in fixed point, because WGSL has no float atomics: each triangle adds its unit normal weighted by
// the corner angle, which is independent of how the mesh was cut into triangles.
#import "render/common"
#import "render/reveal"

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read_write> positions: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> normals: array<atomic<i32>>;   // 4 per body, the last one for skin_torn.wgsl
@group(0) @binding(3) var<storage, read> posesPrev: array<Pose>;
@group(0) @binding(4) var<storage, read> posesCurr: array<Pose>;

#import "render/skin_sheet"
@group(1) @binding(0) var<uniform> info: SurfaceInfo;
@group(1) @binding(1) var<storage, read> triangles: array<u32>;
@group(1) @binding(2) var<storage, read> tears: array<u32>;
@group(1) @binding(3) var<storage, read> springs: array<Spring>;
@group(1) @binding(4) var<storage, read_write> alive: array<u32>;   // three body indices per triangle; NONE when torn
@group(1) @binding(5) var<storage, read_write> torn: Torn;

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

@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) id: vec3u) {
  let t = id.x * 3u;
  if (id.x >= info.triangleCount) { return; }
  let v = vec3u(triangles[t], triangles[t + 1u], triangles[t + 2u]);
  var broken = 0u;
  if (info.hasTears != 0u) { broken = select(0u, 1u, isBroken(tears[t])) | select(0u, 2u, isBroken(tears[t + 1u])) | select(0u, 4u, isBroken(tears[t + 2u])); }
  let arrived = min(positions[v.x].w, min(positions[v.y].w, positions[v.z].w)) > 0.0;
  // A triangle that has lost a vertex names one of them three times, and leaves no pieces.
  if (broken != 0u && arrived && v.x != v.y) {
    let slot = atomicAdd(&torn.count, 1u);
    torn.list[slot] = id.x | (broken << BROKEN_SHIFT);
    atomicMax(&torn.triangles.x, (info.triangleCount + 63u) / 64u);
    atomicMax(&torn.vertices.x, (arrayLength(&positions) + 63u) / 64u);
    atomicMax(&torn.pieces.x, slot / 64u + 1u);
  }
  if (broken != 0u || !arrived) {
    alive[t] = NONE; alive[t + 1u] = NONE; alive[t + 2u] = NONE;
    return;
  }
  alive[t] = v.x; alive[t + 1u] = v.y; alive[t + 2u] = v.z;
  addTriangle(v, positions[v.x].xyz, positions[v.y].xyz, positions[v.z].xyz);
}
