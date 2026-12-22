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

/// Turns the first row of a locked joint to the force it carried in the last step. The stiffness is a tensor,
/// across I + (along - across) n n^T, and stays what it is in the world: each row takes over the old stiffness along its new direction.
fn followLoad(j: ptr<function, Joint>) {
  let force = (*j).lamLin.xyz;
  let size = length(force);
  if (!(size > 0.0)) { return; }
  let n = force / size;
  let old = loadAxis(*j);
  let was = select(vec3f(1.0, 0.0, 0.0), old, dot(old, old) > 0.5);
  let turn = dot(n, was) * dot(n, was);
  let k = (*j).kLin;
  let along = k.y + (k.x - k.y) * turn;
  let across = 0.5 * (k.x + 2.0 * k.y - along);
  (*j).kLin = vec4f(along, across, across, n.y);
  (*j).lamLin.w = n.x;
  (*j).c0Lin.w = n.z;
}

@compute @workgroup_size(64)
fn initJoints(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.jointCount) { return; }
  var j = joints[gid.x];
  if ((j.flags & JF_BROKEN) != 0u) { return; }
  let a = j.bodyA;
  let b = j.bodyB;
  j.massScale = unitOf(inverseMass(a) + inverseMass(b));
  j.angScale = unitOf(inverseInertia(a) + inverseInertia(b));
  if (isLocked(j)) { followLoad(&j); }
  let axis = loadAxis(j);
  let frame = jointFrame(j, bodies[a].x0p.xyz, bodies[a].x0q, bodies[b].x0p.xyz, bodies[b].x0q);
  let error = jointError(j, frame);
  j.c0Lin = vec4f(error.linear, axis.z);
  j.c0Ang = error.angular;
  // The load of the previous step raises the unit of a hard row. Tension adds a geometric stiffness |lambda| r that a linear row
  // meets as |lambda| / r, r being the arms of the joint; without arms there is none.
  let arms = length(j.rA) + length(j.rB);
  let turning = select(0.0, length(j.lamLin.xyz) / arms, arms > 1e-3);
  let gyration = sqrt(j.angScale / max(j.massScale, 1e-30));   // turns a torque into a comparable force
  var loads = abs(j.lamAng);
  if (((j.flags >> JF_ANG_SHIFT) & 3u) == ANG_CONE) { loads = vec4f(loads.x, vec2f(length(j.lamAng.yz)), loads.w); }   // one stiffness for both
  for (var i = 0u; i < 4u; i++) {
    if (i < 3u && !isLocked(j)) {
      if ((j.flags & JF_LIN_HARD) != 0u) {
        j.kLin[i] = warmHard(j.kLin[i], j.massScale + loadUnit(j.lamLin[i], REF_ACCELERATION) + turning, JOINT_WARM_CAP * (j.massScale + loadUnit(j.lamLin[i], REF_ACCELERATION) + turning));
      } else {
        j.kLin[i] = j.stiffLin;   // no ramp, see kAng
      }
    }
    if (i == 3u || (j.flags & JF_ANG_HARD) != 0u) {   // slot 3 is the motor, always hard
      let unit = j.angScale + loadUnit(loads[i], REF_ACCELERATION) * gyration;
      j.kAng[i] = warmHard(j.kAng[i], unit, JOINT_WARM_CAP * unit);
    } else {
      // At its real stiffness from the start, unlike springs: a hinge in a long pole feels the whole lever arm, for which
      // angScale is far too small. A ramp from there never outruns the decay, and the pole falls over.
      j.kAng[i] = j.stiffAng;
    }
  }
  if (isLocked(j)) {
    // Across its load a locked joint stays softer by a fixed factor. As stiff as along it, a few iterations could not swing the load.
    let load = length(j.lamLin.xyz);
    let along = j.massScale + loadUnit(load, REF_ACCELERATION) + turning;
    let across = loadUnit(load, CONTACT_REF_ACCELERATION);
    let limit = JOINT_WARM_CAP * along;
    let kAcross = warmHard(j.kLin.y, j.massScale + turning + across, limit);
    j.kLin = vec4f(warmHard(j.kLin.x, along + across, limit), kAcross, kAcross, axis.y);
  }
  j.lamLin = vec4f(j.lamLin.xyz * warmLambda(linkAlpha()), axis.x);
  j.lamAng *= warmLambda(linkAlpha());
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
    s.k = warmHard(s.k, s.massScale + loadUnit(s.lambda, REF_ACCELERATION), JOINT_WARM_CAP * (s.massScale + loadUnit(s.lambda, REF_ACCELERATION)));
  }
  s.lambda *= warmLambda(linkAlpha());
  springs[gid.x] = s;
}

@compute @workgroup_size(64)
fn initTets(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.tetCount) { return; }
  let t = tets[gid.x];
  let w = vec4f(inverseMass(t.v.x), inverseMass(t.v.y), inverseMass(t.v.z), inverseMass(t.v.w));
  tets[gid.x].k = warmSoft(t.k, tetUnit(t, w), t.lambda);
}
