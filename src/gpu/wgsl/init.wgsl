#import "types"
#import "math"
#import "turn"
// Algorithm 1, lines 3-4: inertial target and initial guess. poses holds x^t on entry and the guess on exit.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> poses: array<Pose>;
@group(0) @binding(2) var<storage, read_write> bodies: array<Body>;
@group(0) @binding(3) var<storage, read> velocities: array<Velocity>;

/// Torque-free rotation over one step. What is conserved is the angular momentum I w, not w, so w turns relative to the body.
/// Symmetric discretisation of Euler's equations in the body frame, solved for w1 with three Newton steps:
///   I w1 + h/2 w1 x I w1 = I w0 - h/2 w0 x I w0
/// Same rule as src/cpu/gyro.ts, but divided by the largest moment so that small bodies stay clear of denormals.
fn gyroscopic(q: vec4f, moments: vec3f, w: vec3f) -> vec3f {
  let j = moments / max(max(moments.x, moments.y), max(moments.z, 1e-30));
  let w0 = qrotInv(q, w);
  let e0 = dot(j * w0, w0);
  // w x J w = d * (w.yzx * w.zxy), because J is diagonal.
  let d = 0.5 * params.dt * vec3f(j.z - j.y, j.x - j.z, j.y - j.x);
  let momentum = j * w0 - d * w0.yzx * w0.zxy;
  var v = w0;
  for (var n = 0; n < 3; n++) {
    let g = j * v + d * v.yzx * v.zxy - momentum;
    let jacobian = mat3x3f(
      vec3f(j.x, d.y * v.z, d.z * v.y),
      vec3f(d.x * v.z, j.y, d.z * v.x),
      vec3f(d.x * v.y, d.y * v.x, j.z));
    let c0 = cross(jacobian[1], jacobian[2]);
    let det = dot(jacobian[0], c0);
    if (abs(det) <= 1e-6 * j.x * j.y * j.z) { break; }
    v -= vec3f(dot(c0, g), dot(cross(jacobian[2], jacobian[0]), g), dot(cross(jacobian[0], jacobian[1]), g)) / det;
  }
  // A step far too long for the spin rate can land on a spurious root; never let it add energy.
  let e1 = dot(j * v, v);
  return qrot(q, v * select(1.0, sqrt(e0 / e1), e1 > e0));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.bodyCount) { return; }
  let flags = bodies[i].flags;
  let pose = poses[i];
  let h = params.dt;
  bodies[i].x0p = vec4f(pose.p.xyz, bodies[i].x0p.w);
  bodies[i].x0q = pose.q;
  var y = pose.p.xyz;
  var turn = vec3f(0.0);
  var guess = pose;
  if ((flags & (BF_DYNAMIC | BF_KINEMATIC)) != 0u && (flags & BF_DEAD) == 0u) {
    let v = velocities[i].lin.xyz;
    var w = velocities[i].ang.xyz;
    if ((flags & BF_PARTICLE) == 0u) {
      if ((flags & BF_DYNAMIC) != 0u) { w = gyroscopic(pose.q, bodies[i].inertia.xyz, w); }
      turn = h * w;
      turn *= min(1.0, FREE_TURN_MAX / max(length(turn), 1e-20));
    }
    y += h * v;
    guess = Pose(vec4f(y, pose.p.w), qexp(pose.q, turn));
    if ((flags & BF_DYNAMIC) != 0u) {
      // Eq. 2, and the VBD paper's adaptive guess (its Eq. 17): include gravity only as far as last step's acceleration
      // followed it. A resting body then starts where it is instead of inside the floor. The smoothstep replaces the paper's
      // linear ratio, whose kink at zero would feed the noise of resting bodies back into them.
      let a = params.gravity * bodies[i].yp.w;
      let previous = (v - velocities[i].prevLin.xyz) * params.invDt;
      let share = smoothstep(0.0, 1.0, dot(previous, a) / max(dot(a, a), 1e-12));
      y += h * h * a;
      guess.p += vec4f(h * h * share * a, 0.0);
    }
  }
  bodies[i].yp = vec4f(y, bodies[i].yp.w);
  bodies[i].yr = vec4f(turn, 0.0);
  poses[i] = guess;
}
