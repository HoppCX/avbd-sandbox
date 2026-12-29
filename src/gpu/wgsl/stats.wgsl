#import "types"
#import "math"
// Whole-scene measurements. Every workgroup of `ofBodies`, `ofManifolds`, `ofJoints` and `ofSprings` reduces its 64 items into one
// record; `merge` folds the records into records[0], which the CPU reads back.
//
// Penetration and joint errors are C*(x^t), measured by the solver when the substep began. They are exact and one substep old.

struct Record {
  penetration: f32,        // m, largest, including the slop that is left on purpose
  jointError: f32,         // m, largest over hard linear joint rows, ropes and rods
  jointErrorSum: f32,
  jointsMeasured: f32,
  kineticEnergy: f32,      // J
  broken: f32,             // joints and springs
  maxSpeed: f32,           // m/s
  _p: f32,
}
/// First record of each kind.
struct Regions { bodies: u32, manifolds: u32, joints: u32, springs: u32 }

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<uniform> regions: Regions;
@group(0) @binding(2) var<storage, read> bodies: array<Body>;
@group(0) @binding(3) var<storage, read> poses: array<Pose>;
@group(0) @binding(4) var<storage, read> velocities: array<Velocity>;
@group(0) @binding(5) var<storage, read> manifolds: array<Manifold>;
@group(0) @binding(6) var<storage, read> joints: array<Joint>;
@group(0) @binding(7) var<storage, read> springs: array<Spring>;
@group(0) @binding(8) var<storage, read> counters: array<u32>;
@group(0) @binding(9) var<storage, read_write> records: array<Record>;

var<workgroup> part: array<Record, 64>;

fn join(a: Record, b: Record) -> Record {
  return Record(max(a.penetration, b.penetration), max(a.jointError, b.jointError), a.jointErrorSum + b.jointErrorSum,
    a.jointsMeasured + b.jointsMeasured, a.kineticEnergy + b.kineticEnergy, a.broken + b.broken, max(a.maxSpeed, b.maxSpeed), 0.0);
}

/// Folds `part` into part[0], eight at a time.
fn fold(lane: u32) {
  workgroupBarrier();
  if (lane < 8u) {
    var sum = part[lane * 8u];
    for (var k = 1u; k < 8u; k++) { sum = join(sum, part[lane * 8u + k]); }
    part[lane * 8u] = sum;
  }
  workgroupBarrier();
  if (lane == 0u) {
    var sum = part[0];
    for (var k = 1u; k < 8u; k++) { sum = join(sum, part[k * 8u]); }
    part[0] = sum;
  }
}

@compute @workgroup_size(64)
fn ofBodies(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let i = group.x * 64u + lane;
  var r = Record();
  if (i < params.bodyCount && (bodies[i].flags & (BF_DYNAMIC | BF_DEAD)) == BF_DYNAMIC) {
    let v = velocities[i].lin.xyz;
    let w = qrotInv(poses[i].q, velocities[i].ang.xyz);
    r.kineticEnergy = 0.5 * (bodies[i].x0p.w * dot(v, v) + dot(bodies[i].inertia.xyz, w * w));
    r.maxSpeed = length(v);
  }
  part[lane] = r;
  fold(lane);
  if (lane == 0u) { records[regions.bodies + group.x] = part[0]; }
}

@compute @workgroup_size(64)
fn ofManifolds(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let m = group.x * 64u + lane;
  var r = Record();
  if (m < counters[CNT_MANIFOLDS]) {
    for (var c = 0u; c < min(manifolds[m].count, 4u); c++) { r.penetration = max(r.penetration, manifolds[m].c[c].c0.x + params.contactSlop); }
  }
  part[lane] = r;
  fold(lane);
  if (lane == 0u) { records[regions.manifolds + group.x] = part[0]; }
}

@compute @workgroup_size(64)
fn ofJoints(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let i = group.x * 64u + lane;
  var r = Record();
  if (i < params.jointCount) {
    let flags = joints[i].flags;
    if ((flags & JF_BROKEN) != 0u) {
      r.broken = 1.0;
    } else if ((flags & JF_LIN_HARD) != 0u) {
      r.jointError = length(joints[i].c0Lin.xyz);
      r.jointErrorSum = r.jointError;
      r.jointsMeasured = 1.0;
    }
  }
  part[lane] = r;
  fold(lane);
  if (lane == 0u) { records[regions.joints + group.x] = part[0]; }
}

@compute @workgroup_size(64)
fn ofSprings(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let i = group.x * 64u + lane;
  var r = Record();
  if (i < params.springCount) {
    let mode = springs[i].flags & 255u;
    if ((springs[i].flags & SF_BROKEN) != 0u) {
      r.broken = 1.0;
    } else if (mode != SF_SPRING) {
      // A slack rope satisfies its constraint.
      r.jointError = select(abs(springs[i].c0), max(springs[i].c0, 0.0), mode == SF_ROPE);
      r.jointErrorSum = r.jointError;
      r.jointsMeasured = 1.0;
    }
  }
  part[lane] = r;
  fold(lane);
  if (lane == 0u) { records[regions.springs + group.x] = part[0]; }
}

fn groupsOf(items: u32) -> u32 { return (items + 63u) / 64u; }

@compute @workgroup_size(64)
fn merge(@builtin(local_invocation_index) lane: u32) {
  let first = array<u32, 4>(regions.bodies, regions.manifolds, regions.joints, regions.springs);
  let count = array<u32, 4>(groupsOf(params.bodyCount), groupsOf(counters[CNT_MANIFOLDS]), groupsOf(params.jointCount), groupsOf(params.springCount));
  var r = Record();
  for (var kind = 0u; kind < 4u; kind++) {
    for (var i = lane; i < count[kind]; i += 64u) { r = join(r, records[first[kind] + i]); }
  }
  part[lane] = r;
  fold(lane);
  if (lane == 0u) { records[0] = part[0]; }
}
