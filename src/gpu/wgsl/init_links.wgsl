#import "types"
#import "math"
#import "joint"
#import "spring"
#import "tet"
#import "masses"
// Warm start and C*(x^t) of joints, springs and tets (Algorithm 1, lines 5-6; Eq. 18). Runs after init.wgsl, when bodies holds
// x^t. The stiffness units are refreshed here too, so changing the time step or linking bodies at run time needs no extra care.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> bodies: array<Body>;
@group(0) @binding(2) var<storage, read_write> joints: array<Joint>;
@group(0) @binding(3) var<storage, read_write> springs: array<Spring>;
@group(0) @binding(4) var<storage, read_write> tets: array<Tet>;

@compute @workgroup_size(64)
fn initJoints(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.jointCount) { return; }
  var j = joints[gid.x];
  if ((j.flags & JF_BROKEN) != 0u) { return; }
  let a = j.bodyA;
  let b = j.bodyB;
  j.massScale = unitOf(inverseMass(a) + inverseMass(b));
  j.angScale = unitOf(inverseInertia(a) + inverseInertia(b));
  let frame = jointFrame(j, bodies[a].x0p.xyz, bodies[a].x0q, bodies[b].x0p.xyz, bodies[b].x0q);
  let error = jointError(j, frame);
  j.c0Lin = vec4f(error.linear, 0.0);
  j.c0Ang = error.angular;
  // The load of the previous step raises the unit of a hard row. Tension adds a geometric stiffness |lambda| r that a linear row
  // meets as |lambda| / r, r being the arms of the joint; without arms there is none.
  let arms = length(j.rA) + length(j.rB);
  let turning = select(0.0, length(j.lamLin.xyz) / arms, arms > 1e-3);
  let gyration = sqrt(j.angScale / max(j.massScale, 1e-30));   // turns a torque into a comparable force
  for (var i = 0u; i < 4u; i++) {
    if (i < 3u) {
      if ((j.flags & JF_LIN_HARD) != 0u) {
        j.kLin[i] = warmHard(j.kLin[i], j.massScale + loadUnit(j.lamLin[i], REF_ACCELERATION) + turning, JOINT_WARM_CAP);
      } else {
        j.kLin[i] = warmSoft(j.kLin[i], j.massScale, j.stiffLin);
      }
    }
    if (i == 3u || (j.flags & JF_ANG_HARD) != 0u) {   // slot 3 is the motor, always hard
      j.kAng[i] = warmHard(j.kAng[i], j.angScale + loadUnit(j.lamAng[i], REF_ACCELERATION) * gyration, JOINT_WARM_CAP);
    } else {
      j.kAng[i] = warmSoft(j.kAng[i], j.angScale, j.stiffAng);
    }
  }
  j.lamLin *= warmLambda();
  j.lamAng *= warmLambda();
  joints[gid.x] = j;
}

@compute @workgroup_size(64)
fn initSprings(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.springCount) { return; }
  var s = springs[gid.x];
  if ((s.flags & SF_BROKEN) != 0u) { return; }
  s.massScale = unitOf(inverseMass(s.bodyA) + inverseMass(s.bodyB));
  let a = bodies[s.bodyA].x0p.xyz - bodies[s.bodyB].x0p.xyz;
  let d = a + (qrot(bodies[s.bodyA].x0q, s.rA) - qrot(bodies[s.bodyB].x0q, s.rB));
  s.c0 = length(d) - s.rest;
  if ((s.flags & 255u) == SF_SPRING) {
    s.k = warmSoft(s.k, s.massScale, s.stiffness);
  } else {
    s.k = warmHard(s.k, s.massScale + loadUnit(s.lambda, REF_ACCELERATION), JOINT_WARM_CAP);
  }
  s.lambda *= warmLambda();
  springs[gid.x] = s;
}

@compute @workgroup_size(64)
fn initTets(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.tetCount) { return; }
  let t = tets[gid.x];
  let w = vec4f(inverseMass(t.v.x), inverseMass(t.v.y), inverseMass(t.v.z), inverseMass(t.v.w));
  tets[gid.x].k = warmSoft(t.k, tetUnit(t, w), t.lambda);
}
