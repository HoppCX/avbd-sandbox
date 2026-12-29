#import "types"
#import "math"
#import "joint"
#import "spring"
#import "tet"
#import "masses"
#import "exclusions"
#import "break_log"
// Algorithm 1, lines 26-35, for joints, springs and tets. Dispatched per constraint type.

/// True in the pipeline used for the last iteration of a step, which also tests for breakage and records loads.
override LAST: bool = false;

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> poses: array<Pose>;
@group(0) @binding(2) var<storage, read> bodies: array<Body>;
@group(0) @binding(3) var<storage, read_write> joints: array<Joint>;
@group(0) @binding(4) var<storage, read_write> springs: array<Spring>;
@group(0) @binding(5) var<storage, read_write> tets: array<Tet>;
@group(0) @binding(6) var<storage, read_write> adjacency: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> breaks: array<atomic<u32>>;

@compute @workgroup_size(64)
fn dualJoints(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.jointCount) { return; }
  var j = joints[gid.x];
  if ((j.flags & JF_BROKEN) != 0u) { return; }
  let a = poses[j.bodyA];
  let b = poses[j.bodyB];
  let frame = jointFrame(j, a.p.xyz, a.q, b.p.xyz, b.q);
  let row = jointForce(j, frame, linkAlpha(), 0.0, vec3f(0.0));
  // Soft rows ignore lambda when they are evaluated; storing their force here is for display and breakage only.
  let locked = isLocked(j);
  let force = select(row.lamLin, frame.lines * row.lamLin, locked);
  j.lamLin = vec4f(clamp(force, vec3f(-LAMBDA_MAX), vec3f(LAMBDA_MAX)), j.lamLin.w);
  j.lamAng = clamp(row.lamAng, vec4f(-LAMBDA_MAX), vec4f(LAMBDA_MAX));
  if (!vbdMode()) {
    let before = j.kLin.y;
    let hardLin = (j.flags & JF_LIN_HARD) != 0u;
    let hardAng = (j.flags & JF_ANG_HARD) != 0u;
    for (var i = 0u; i < 3u; i++) {
      if (row.freeLin[i]) {
        let grown = rampHard(j.kLin[i], j.massScale, row.cLin[i]);
        j.kLin[i] = select(min(j.stiffLin, grown), grown, hardLin);
      }
      if (row.freeAng[i]) {
        let grown = rampHard(j.kAng[i], j.angScale, row.cAng[i]);
        j.kAng[i] = select(min(j.stiffAng, grown), grown, hardAng);
      }
    }
    if (locked && row.freeLin.y) {   // one stiffness across the load, whichever way the two rows happen to lie
      let across = rampHard(before, j.massScale, length(row.cLin.yz));
      j.kLin.y = across;
      j.kLin.z = across;
    }
    if (row.freeAng.w) { j.kAng.w = rampHard(j.kAng.w, j.angScale, row.cAng.w); }
  }
  if (LAST) {
    j.peak = row.strain;
    if (j.peak > 1.0) {
      j.flags |= JF_BROKEN;
      endExclusion(j);
      logBreak(gid.x);
    }
  }
  joints[gid.x] = j;
}

@compute @workgroup_size(64)
fn dualSprings(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.springCount) { return; }
  var s = springs[gid.x];
  if ((s.flags & SF_BROKEN) != 0u) { return; }
  // Nothing changes for a spring at its full stiffness before the last update.
  if (!LAST && (s.flags & 255u) == SF_SPRING && s.k >= s.stiffness) { return; }
  let a = poses[s.bodyA];
  let b = poses[s.bodyB];
  let f = springForce(s, a.p.xyz, a.q, b.p.xyz, b.q, linkAlpha(), Motion(), Motion());
  s.lambda = clamp(f.lambda, -LAMBDA_MAX, LAMBDA_MAX);
  if (!vbdMode() && f.free) {
    if ((s.flags & 255u) == SF_SPRING) {
      s.k = rampSoft(s.k, s.massScale, f.c, s.stiffness);
    } else {
      s.k = rampHard(s.k, s.massScale, f.c);
    }
  }
  if (LAST) {
    s.load = s.lambda;
    s.over = max(f.strain, 1.0);
    if (f.strain > 1.0 && (s.flags & SF_THREAD) == 0u) {   // threads: tear.wgsl
      s.flags |= SF_BROKEN;
      s.load = 0.0;
      logBreak(LOG_SPRING | gid.x);
    }
  }
  springs[gid.x] = s;
}

@compute @workgroup_size(64)
fn dualTets(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.tetCount) { return; }
  let t = tets[gid.x];
  let shape = tetShape(t, poses[t.v.x].p.xyz, poses[t.v.y].p.xyz, poses[t.v.z].p.xyz, poses[t.v.w].p.xyz);
  let c = shape.j - 1.0;
  if (LAST) { tets[gid.x].lam = t.k * c; }
  if (vbdMode() || t.k >= t.lambda) { return; }
  let w = vec4f(inverseMass(t.v.x), inverseMass(t.v.y), inverseMass(t.v.z), inverseMass(t.v.w));
  tets[gid.x].k = rampSoft(t.k, tetUnit(t, w), c, t.lambda);
}
