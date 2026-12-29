// GPU-driven drawing in three dispatches: classify every instance for every view, turn the counts into indirect draws, then
// scatter instance indices into the slots those draws read. Views are the camera, the shadow cascades and the hover outline.
#import "render/common"

struct MeshInfo { ranges: array<vec4u, $BUCKETS> }   // index count, first index, base vertex

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> meshes: MeshInfo;
@group(0) @binding(2) var<storage, read> insts: array<Inst>;
@group(0) @binding(3) var<storage, read_write> codes: array<u32>;                 // 6 bits per view: bucket + 1, 0 = culled
@group(0) @binding(4) var<storage, read_write> counts: array<atomic<u32>, $DRAWS>;
@group(0) @binding(5) var<storage, read_write> draws: array<Draw, $DRAWS>;
@group(0) @binding(6) var<storage, read_write> list: array<u32>;

const BUCKETS: u32 = $BUCKETSu;
const DRAWS: u32 = $DRAWSu;

/// Mesh detail from the projected radius in pixels. Limits keep the silhouette's deviation from a circle below a quarter pixel.
fn bucketOf(inst: Inst, px: f32, camera: bool) -> u32 {
  switch inst.surf & 255u {
    case MESH_BOX: { return $FIRST_BOXu; }
    case MESH_SPHERE: {
      return $FIRST_SPHEREu + select(select(select(select(4u, 3u, px < 400.0), 2u, px < 90.0), 1u, px < 22.0), 0u, px < 6.0);
    }
    case MESH_CAPSULE: { return $FIRST_CAPSULEu + select(select(select(3u, 2u, px < 115.0), 1u, px < 20.0), 0u, px < 4.0); }
    case MESH_CYLINDER: { return $FIRST_CYLINDERu + select(select(2u, 1u, px < 40.0), 0u, px < 8.0); }
    case MESH_TORUS: { return $FIRST_TORUSu + select(select(2u, 1u, px < 50.0), 0u, px < 10.0); }
    // As many triangles as it has, whatever its size.
    case MESH_HULL: { return $FIRST_HULLu + (u32(inst.dims.x) & 3u); }
    default: { return $FIRST_COILu + select(1u, 0u, px < 90.0 || !camera); }
  }
}

fn cameraCode(inst: Inst) -> u32 {
  for (var i = 0u; i < 5u; i++) {
    if (dot(frame.planes[i].xyz, inst.p) + frame.planes[i].w < -inst.bound) { return 0u; }
  }
  let depth = max(dot(inst.p - frame.eye.xyz, frame.forward.xyz), frame.eye.w);
  let scale = frame.right.w / depth;
  if (inst.bound * scale < 0.3) { return 0u; }
  // Long thin things (ropes, springs) need detail for their thickness, not their length.
  let size = select(inst.bound, inst.dims.x, (inst.surf & 255u) == MESH_CAPSULE);
  return 1u + bucketOf(inst, size * scale, true);
}

fn cascadeCode(inst: Inst, c: u32) -> u32 {
  let info = frame.cascades[c];
  let m = frame.views[VIEW_CASCADE0 + c] * vec4f(inst.p, 1.0);
  let r = inst.bound / info.y;
  let rz = inst.bound / info.z;
  if (abs(m.x) > 1.0 + r || abs(m.y) > 1.0 + r || m.z < -rz || m.z > 1.0 + rz) { return 0u; }
  if (inst.bound < 0.5 * info.x) { return 0u; }
  let size = select(inst.bound, inst.dims.x, (inst.surf & 255u) == MESH_CAPSULE);
  return 1u + bucketOf(inst, size / info.x, false);
}

@compute @workgroup_size(64)
fn classify(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= frame.visualCount + frame.springCount + frame.chipCount) { return; }
  let inst = insts[i];
  var code = 0u;
  if (inst.bound >= 0.0) {
    let main = cameraCode(inst);
    code = main;
    if ((frame.flags & FF_SHADOWS) != 0u) {
      for (var c = 0u; c < CASCADES; c++) { code |= cascadeCode(inst, c) << (6u * (VIEW_CASCADE0 + c)); }
    }
    if ((frame.flags & FF_OUTLINE) != 0u && inst.body == frame.highlight) { code |= main << (6u * VIEW_HIGHLIGHT); }
  }
  codes[i] = code;
  for (var v = 0u; v < VIEWS; v++) {
    let bucket = (code >> (6u * v)) & 63u;
    if (bucket > 0u) { atomicAdd(&counts[v * BUCKETS + bucket - 1u], 1u); }
  }
}

/// Exclusive prefix sum over the counts. Afterwards each counter is the write cursor of its draw.
@compute @workgroup_size(1)
fn args() {
  var base = 0u;
  for (var d = 0u; d < DRAWS; d++) {
    let n = atomicLoad(&counts[d]);
    let mesh = meshes.ranges[d % BUCKETS];
    draws[d] = Draw(mesh.x, n, mesh.y, mesh.z, 0u, base, 0u, 0u);
    atomicStore(&counts[d], base);
    base += n;
  }
}

@compute @workgroup_size(64)
fn scatter(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= frame.visualCount + frame.springCount + frame.chipCount) { return; }
  let code = codes[i];
  for (var v = 0u; v < VIEWS; v++) {
    let bucket = (code >> (6u * v)) & 63u;
    if (bucket > 0u) { list[atomicAdd(&counts[v * BUCKETS + bucket - 1u], 1u)] = i; }
  }
}
