#import "types"
#import "history"
// Joints, springs and tetrahedra: which of them are broken after every tick, and the multipliers and stiffness they start a segment with.

@group(0) @binding(0) var<uniform> place: Place;
@group(0) @binding(1) var<storage, read_write> kept: array<u32>;
@group(0) @binding(2) var<storage, read_write> joints: array<Joint>;
@group(0) @binding(3) var<storage, read_write> springs: array<Spring>;
@group(0) @binding(4) var<storage, read_write> tets: array<Tet>;

fn put4(at: u32, v: vec4f) {
  let w = bitcast<vec4u>(v);
  for (var c = 0u; c < 4u; c++) { kept[at + c] = w[c]; }
}
fn get4(at: u32) -> vec4f { return bitcast<vec4f>(vec4u(kept[at], kept[at + 1u], kept[at + 2u], kept[at + 3u])); }

@compute @workgroup_size(64)
fn keepBroken(@builtin(global_invocation_id) gid: vec3u) {
  let first = gid.x * 32u;
  if (first < place.jointCount) {
    var bits = 0u;
    for (var b = 0u; b < min(32u, place.jointCount - first); b++) { bits |= select(0u, 1u << b, (joints[first + b].flags & JF_BROKEN) != 0u); }
    kept[place.tick + place.brokenJoints + gid.x] = bits;
  }
  if (first < place.springCount) {
    var bits = 0u;
    for (var b = 0u; b < min(32u, place.springCount - first); b++) { bits |= select(0u, 1u << b, (springs[first + b].flags & SF_BROKEN) != 0u); }
    kept[place.tick + place.brokenSprings + gid.x] = bits;
  }
}

@compute @workgroup_size(64)
fn restoreBroken(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i < place.jointCount) {
    let broken = ((kept[place.tick + place.brokenJoints + i / 32u] >> (i & 31u)) & 1u) != 0u;
    joints[i].flags = (joints[i].flags & ~JF_BROKEN) | select(0u, JF_BROKEN, broken);
  }
  if (i < place.springCount) {
    let broken = ((kept[place.tick + place.brokenSprings + i / 32u] >> (i & 31u)) & 1u) != 0u;
    springs[i].flags = (springs[i].flags & ~SF_BROKEN) | select(0u, SF_BROKEN, broken);
  }
}

@compute @workgroup_size(64)
fn keepSolver(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i < place.jointCount) {
    let at = place.joints + i * KEPT_JOINT;
    put4(at, vec4f(joints[i].mass, joints[i].stiffLin, joints[i].stiffAng, joints[i].motorSpeed));
    put4(at + 4u, joints[i].lamLin);
    put4(at + 8u, joints[i].lamAng);
    put4(at + 12u, joints[i].kLin);
    put4(at + 16u, joints[i].kAng);
    put4(at + 20u, joints[i].c0Lin);
  }
  if (i < place.springCount) { put4(place.springs + i * 4u, vec4f(springs[i].stiffness, springs[i].damping, springs[i].lambda, springs[i].k)); }
  if (i < place.tetCount) { kept[place.tets + i] = bitcast<u32>(tets[i].k); }
}

@compute @workgroup_size(64)
fn restoreSolver(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i < place.jointCount) {
    let at = place.joints + i * KEPT_JOINT;
    let first = get4(at);
    joints[i].mass = first.x;
    joints[i].stiffLin = first.y;
    joints[i].stiffAng = first.z;
    joints[i].motorSpeed = first.w;
    joints[i].lamLin = get4(at + 4u);
    joints[i].lamAng = get4(at + 8u);
    joints[i].kLin = get4(at + 12u);
    joints[i].kAng = get4(at + 16u);
    joints[i].c0Lin = get4(at + 20u);
  }
  if (i < place.springCount) {
    let s = get4(place.springs + i * 4u);
    springs[i].stiffness = s.x;
    springs[i].damping = s.y;
    springs[i].lambda = s.z;
    springs[i].k = s.w;
  }
  if (i < place.tetCount) { tets[i].k = bitcast<f32>(kept[place.tets + i]); }
}
