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
  if (size <= 0.0) { return; }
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
  // What the joint has to hold raises the unit of its hard rows. Tension adds a geometric stiffness |lambda| r that a linear row meets as
  // |lambda| / r, r being the arms of the joint; without arms there is none. The arm on a body that cannot turn means nothing: it is the
  // distance to the origin of the world for a joint that hangs in the air.
  let hardLin = (j.flags & JF_LIN_HARD) != 0u;
  let hardAng = (j.flags & JF_ANG_HARD) != 0u;
  let force = length(j.lamLin.xyz);
  if (hardLin) { j.stiffLin = runningMean(j.stiffLin, force); }
  if (hardAng) { j.stiffAng = runningMean(j.stiffAng, length(j.lamAng.xyz)); }
  let held = heldUnit(j.mass, select(HELD_ACCELERATION_MIN * j.mass, j.stiffLin, hardLin));
  let least = ACROSS_SHARE * held;
  let inverseA = inverseInertia(a);
  let inverseB = inverseInertia(b);
  let arms = select(0.0, length(j.rA), inverseA > 0.0) + select(0.0, length(j.rB), inverseB > 0.0);
  let turning = select(0.0, force / arms, arms > 1e-3);
  if (isLocked(j)) {
    // Across its load a locked joint stays softer by a fixed factor. As stiff as along it, a few iterations could not swing the load.
    let along = j.massScale + held;
    let across = j.massScale + turning + least;
    let kAcross = warmHard(j.kLin.y, across, JOINT_WARM_CAP * across);
    j.kLin = vec4f(warmHard(j.kLin.x, along, JOINT_WARM_CAP * along), kAcross, kAcross, axis.y);
  } else {
    for (var i = 0u; i < 3u; i++) {
      let unit = j.massScale + turning + clamp(loadUnit(j.lamLin[i], REF_ACCELERATION), least, held);
      j.kLin[i] = select(j.stiffLin, warmHard(j.kLin[i], unit, JOINT_WARM_CAP * unit), hardLin);   // soft: no ramp, see below
    }
  }
  let gyration = sqrt(j.angScale / max(j.massScale, 1e-30));   // turns a torque into a comparable force
  if (hardAng) {
    let unit = j.angScale + 0.25 * held * arms * arms + loadUnit(j.stiffAng, REF_ACCELERATION) * gyration;
    for (var i = 0u; i < 3u; i++) { j.kAng[i] = warmHard(j.kAng[i], unit, JOINT_WARM_CAP * unit); }
  } else {
    // At its real stiffness from the start, unlike springs: a hinge in a long pole feels the whole lever arm, for which
    // angScale is far too small. A ramp from there never outruns the decay, and the pole falls over.
    j.kAng = vec4f(vec3f(j.stiffAng), j.kAng.w);
  }
  let motor = j.angScale + loadUnit(j.lamAng.w, REF_ACCELERATION) * gyration;
  j.kAng.w = warmHard(j.kAng.w, motor, JOINT_WARM_CAP * motor);
  j.lamLin = vec4f(j.lamLin.xyz * warmLambda(linkAlpha()), axis.x);
  j.lamAng *= warmLambda(linkAlpha());
  joints[gid.x] = j;
}

/// Asks threads, whose flags nothing here changes.
fn gone(thread: u32) -> bool { return thread != NONE && (springs[thread].flags & SF_BROKEN) != 0u; }

@compute @workgroup_size(64)
fn initSprings(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.springCount) { return; }
  var s = springs[gid.x];
  if ((s.flags & SF_BROKEN) != 0u) {
    springs[gid.x].over = 0.0;
    return;
  }
  if ((s.flags & SF_DIAGONAL) != 0u && (gone(s.pairA) || gone(s.pairB))) {
    springs[gid.x].flags = s.flags | SF_BROKEN;
    springs[gid.x].load = 0.0;
    return;
  }
  s.massScale = unitOf(inverseMass(s.bodyA) + inverseMass(s.bodyB));
  let a = bodies[s.bodyA].x0p.xyz - bodies[s.bodyB].x0p.xyz;
  let d = a + (qrot(bodies[s.bodyA].x0q, s.rA) - qrot(bodies[s.bodyB].x0q, s.rB));
  s.c0 = length(d) - s.rest;
  if ((s.flags & 255u) == SF_SPRING) {
    s.k = warmSoft(s.k, s.massScale, s.stiffness);
  } else {
    s.damping = runningMean(s.damping, abs(s.lambda));
    let unit = s.massScale + heldUnit(s.stiffness, s.damping);
    s.k = warmHard(s.k, unit, JOINT_WARM_CAP * unit);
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
