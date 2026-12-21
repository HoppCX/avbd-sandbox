#import "rows"
// Joint rows, evaluated at the current iterate. Table of rows and Jacobians: docs/ARCHITECTURE.md, "Joints".

const ANG_FREE: u32 = 0u;
const ANG_FIXED: u32 = 1u;
const ANG_HINGE: u32 = 2u;
const ANG_CONE: u32 = 3u;

/// Geometry of a joint for one pair of poses.
struct JointFrame {
  axes: mat3x3f,     // columns a_x, a_y, a_z of A's joint frame
  xB: vec3f,         // B's hinge / twist axis
  rA: vec3f,
  rB: vec3f,
  d: vec3f,          // pA - pB
  swingAxis: vec3f,  // rotating B about it opens the cone
  linear: vec3f,     // a_i . d
  angular: vec3f,    // slot values: rotation error, or (twist, hinge y, hinge z), or (twist, swing, -)
}

const TWO_PI: f32 = 6.28318530718;
fn wrapAngle(a: f32) -> f32 { return a - TWO_PI * round(a / TWO_PI); }

fn jointFrame(j: Joint, pA: vec3f, qA: vec4f, pB: vec3f, qB: vec4f) -> JointFrame {
  var f: JointFrame;
  let fA = qmul(qA, j.qA);
  let fB = qmul(qB, j.qB);
  f.axes = qmat(fA);
  f.rA = qrot(qA, j.rA);
  f.rB = qrot(qB, j.rB);
  // Centres first: their difference is small and exact, the anchors are small already.
  f.d = (pA - pB) + (f.rA - f.rB);
  f.linear = f.d * f.axes;
  f.xB = qrot(fB, vec3f(1.0, 0.0, 0.0));
  let mode = (j.flags >> JF_ANG_SHIFT) & 3u;
  if (mode == ANG_FIXED) {
    f.angular = qdiff(fA, fB) * f.axes;
  } else if (mode != ANG_FREE) {
    // Twist of B relative to A about x: the x-w part of the relative quaternion (swing-twist split).
    let rel = qmul(qconj(fA), fB);
    let middle = 0.5 * (j.limits.x + j.limits.y);
    let twist = middle + wrapAngle(2.0 * atan2(rel.x, rel.w) - middle);
    let xA = f.axes[0];
    if (mode == ANG_HINGE) {
      let e = cross(f.xB, xA) * f.axes;
      f.angular = vec3f(twist, e.y, e.z);
    } else {
      let s = cross(xA, f.xB);
      let sine = length(s);
      f.swingAxis = select(f.axes[1], s / max(sine, 1e-9), sine > 1e-6);
      f.angular = vec3f(twist, atan2(sine, dot(xA, f.xB)), 0.0);
    }
  }
  return f;
}

/// Signed violation or error of every row at one pose pair; Eq. 18 needs it at x^t. Slot w of the angular part is the twist
/// itself, from which the motor measures its travel.
struct JointError { linear: vec3f, angular: vec4f }

fn jointError(j: Joint, f: JointFrame) -> JointError {
  let locked = (vec3u(j.flags) & vec3u(JF_LIN_X, JF_LIN_Y, JF_LIN_Z)) != vec3u(0u);
  var linear = select(vec3f(0.0), f.linear, locked);
  if (!locked.x && (j.flags & JF_SLIDER_LIMIT) != 0u) { linear.x = violation(f.linear.x, -j.limits.w, -j.limits.z); }
  var angular = vec3f(0.0);
  switch ((j.flags >> JF_ANG_SHIFT) & 3u) {
    case ANG_FIXED: { angular = f.angular; }
    case ANG_HINGE: {
      angular = f.angular;
      angular.x = select(0.0, violation(f.angular.x, j.limits.x, j.limits.y), (j.flags & JF_HINGE_LIMIT) != 0u);
    }
    case ANG_CONE: { angular = vec3f(violation(f.angular.x, j.limits.x, j.limits.y), max(f.angular.y - j.swing, 0.0), 0.0); }
    default: {}
  }
  return JointError(linear, vec4f(angular, f.angular.x));
}

/// All rows of a joint. Slot order as in Joint.lamLin / Joint.lamAng; unused slots stay zero.
struct JointForce {
  cLin: vec3f, lamLin: vec3f, kLin: vec3f, freeLin: vec3<bool>,
  cAng: vec4f, lamAng: vec4f, kAng: vec4f, freeAng: vec4<bool>,
}

fn setLinear(out: ptr<function, JointForce>, i: u32, r: Row) {
  (*out).cLin[i] = r.c; (*out).lamLin[i] = r.lambda; (*out).kLin[i] = r.k; (*out).freeLin[i] = r.free;
}
fn setAngular(out: ptr<function, JointForce>, i: u32, r: Row) {
  (*out).cAng[i] = r.c; (*out).lamAng[i] = r.lambda; (*out).kAng[i] = r.k; (*out).freeAng[i] = r.free;
}

fn jointForce(j: Joint, f: JointFrame, alpha: f32) -> JointForce {
  var out: JointForce;
  // Rows of finite stiffness have neither a multiplier nor regularisation (Eq. 7, 16); zeroing both turns the hard row
  // functions into f = k C.
  let hardLin = select(0.0, 1.0, (j.flags & JF_LIN_HARD) != 0u);
  let hardAng = select(0.0, 1.0, (j.flags & JF_ANG_HARD) != 0u);
  let lamLin = hardLin * j.lamLin.xyz;
  let lamAng = hardAng * j.lamAng.xyz;
  let c0Lin = hardLin * j.c0Lin.xyz;
  let c0Ang = hardAng * j.c0Ang.xyz;

  for (var i = 0u; i < 3u; i++) {
    if ((j.flags & (JF_LIN_X << i)) != 0u) {
      setLinear(&out, i, hardRow(f.linear[i] - alpha * c0Lin[i], j.kLin[i], lamLin[i]));
    }
  }
  if ((j.flags & (JF_LIN_X | JF_SLIDER_LIMIT)) == JF_SLIDER_LIMIT) {
    // Travel is the position of B along A's x axis, the negative of a_x . (pA - pB).
    setLinear(&out, 0u, rangeRow(f.linear.x, -j.limits.w, -j.limits.z, c0Lin.x, alpha, j.kLin.x, lamLin.x));
  }

  let mode = (j.flags >> JF_ANG_SHIFT) & 3u;
  if (mode == ANG_FIXED || mode == ANG_HINGE) {
    for (var i = select(0u, 1u, mode == ANG_HINGE); i < 3u; i++) {
      setAngular(&out, i, hardRow(f.angular[i] - alpha * c0Ang[i], j.kAng[i], lamAng[i]));
    }
  }
  if (mode == ANG_CONE || (mode == ANG_HINGE && (j.flags & JF_HINGE_LIMIT) != 0u)) {
    setAngular(&out, 0u, rangeRow(f.angular.x, j.limits.x, j.limits.y, c0Ang.x, alpha, j.kAng.x, lamAng.x));
  }
  if (mode == ANG_CONE) {
    // The swing angle is never negative, so its lower bound can never act.
    setAngular(&out, 1u, rangeRow(f.angular.y, -1.0, j.swing, c0Ang.y, alpha, j.kAng.y, lamAng.y));
  }
  if (mode == ANG_HINGE && (j.flags & JF_MOTOR) != 0u) {
    let c = wrapAngle(f.angular.x - j.c0Ang.w) - j.motorSpeed * params.dt;
    let raw = j.kAng.w * c + j.lamAng.w;
    let lambda = clamp(raw, -j.motorMaxTorque, j.motorMaxTorque);
    let k = select(clampedStiffness(j.kAng.w, lambda, j.lamAng.w, c), j.kAng.w, raw == lambda);
    setAngular(&out, 3u, Row(c, lambda, k, raw == lambda));
  }
  return out;
}

/// dC/d(theta_A) of the angular slots; body B sees the negatives.
fn jointAxes(j: Joint, f: JointFrame) -> mat4x3f {
  let xA = f.axes[0];
  switch ((j.flags >> JF_ANG_SHIFT) & 3u) {
    case ANG_FIXED: { return mat4x3f(xA, f.axes[1], f.axes[2], vec3f(0.0)); }
    case ANG_HINGE: { return mat4x3f(-xA, f.axes[1], f.axes[2], -xA); }
    case ANG_CONE: {
      // Exact gradient of the twist angle. It equals a_x without swing and leans towards x_B as the cone opens.
      let g = (xA + f.xB) / max(1.0 + dot(xA, f.xB), 0.1);
      return mat4x3f(-g, -f.swingAxis, vec3f(0.0), vec3f(0.0));
    }
    default: { return mat4x3f(vec3f(0.0), vec3f(0.0), vec3f(0.0), vec3f(0.0)); }
  }
}

/// Diagonal rotational stiffness from the second derivative of the angular rows. Fixed rows have none at C = 0.
fn jointAngularStiffness(j: Joint, f: JointFrame, lambda: vec4f) -> vec3f {
  let mode = (j.flags >> JF_ANG_SHIFT) & 3u;
  if (mode == ANG_HINGE) {
    // lambda_y a_y.(x_B x x_A) + lambda_z a_z.(x_B x x_A) = x_B . (lambda_y a_z - lambda_z a_y): one vector fixed to each body.
    return leverStiffness(lambda.y * f.axes[2] - lambda.z * f.axes[1], f.xB);
  }
  if (mode == ANG_CONE) {
    // Tilting sideways by s changes the swing angle by cot(angle) s^2 / 2.
    let side = cross(f.swingAxis, f.xB);
    let cotangent = min(abs(dot(f.axes[0], f.xB)) / max(length(cross(f.axes[0], f.xB)), 1e-3), 10.0);
    return abs(lambda.y) * cotangent * abs(side);
  }
  return vec3f(0.0);
}
