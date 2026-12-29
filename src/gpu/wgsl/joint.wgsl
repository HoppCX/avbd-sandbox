#import "rows"
// Joint rows, evaluated at the current iterate. Table of rows and Jacobians: docs/ARCHITECTURE.md, "Joints".

const ANG_FREE: u32 = 0u;
const ANG_FIXED: u32 = 1u;
const ANG_HINGE: u32 = 2u;
const ANG_CONE: u32 = 3u;

/// Geometry of a joint for one pair of poses.
struct JointFrame {
  axes: mat3x3f,     // columns a_x, a_y, a_z of A's joint frame
  lines: mat3x3f,    // directions of the linear rows: the axes, or for a locked joint its load and two directions across it
  xB: vec3f,         // B's hinge / twist axis
  rA: vec3f,
  rB: vec3f,
  d: vec3f,          // pA - pB
  swingY: vec3f,     // gradients of the two tilt components of a cone with respect to a rotation of B
  swingZ: vec3f,
  linear: vec3f,     // d along the lines
  angular: vec3f,    // slot values: rotation error, or (twist, hinge y, hinge z), or (twist, tilt y, tilt z)
}

const TWO_PI: f32 = 6.28318530718;
/// Bounds the Jacobian of the tilt where the axes of a cone are nearly opposite.
const MAX_STRETCH: f32 = 5.0;
fn wrapAngle(a: f32) -> f32 { return a - TWO_PI * round(a / TWO_PI); }

/// A joint that locks all three linear rows: its error pA - pB needs no frame, so its rows follow the load and turn with neither body.
fn isLocked(j: Joint) -> bool { return (j.flags & JF_LOCKED) == JF_LOCKED; }
/// Direction of the load a locked joint carried in the last step, fixed during a step; zero until there is one.
fn loadAxis(j: Joint) -> vec3f { return vec3f(j.lamLin.w, j.kLin.w, j.c0Lin.w); }

fn jointFrame(j: Joint, pA: vec3f, qA: vec4f, pB: vec3f, qB: vec4f) -> JointFrame {
  var f: JointFrame;
  let fA = qmul(qA, j.qA);
  let fB = qmul(qB, j.qB);
  f.axes = qmat(fA);
  f.rA = qrot(qA, j.rA);
  f.rB = qrot(qB, j.rB);
  // Centres first: their difference is small and exact, the anchors are small already.
  f.d = (pA - pB) + (f.rA - f.rB);
  f.lines = f.axes;
  if (isLocked(j)) {
    let load = loadAxis(j);
    let n = select(vec3f(1.0, 0.0, 0.0), load, dot(load, load) > 0.5);
    let t = tangentOf(n);
    f.lines = mat3x3f(n, t, cross(n, t));
  }
  f.linear = f.d * f.lines;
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
      // The tilt is the rotation vector that takes x_A to x_B: angle * u with u = x_A x x_B / |x_A x x_B|.
      let s = cross(xA, f.xB);
      let sine = length(s);
      let cosine = dot(xA, f.xB);
      f.swingY = f.axes[1];
      f.swingZ = f.axes[2];
      if (sine > 1e-4) {
        let swing = atan2(sine, cosine);
        let u = s / sine;
        let along = u * f.axes;
        // Turning about u changes the angle; turning about x_B x u moves u around the cone, by angle / sin(angle) per radian.
        let around = min(swing / sine, MAX_STRETCH) * cross(f.xB, u);
        f.swingY = along.y * u - along.z * around;
        f.swingZ = along.z * u + along.y * around;
        f.angular = vec3f(twist, swing * along.yz);
      } else if (cosine < 0.0) {
        f.angular = vec3f(twist, 0.5 * TWO_PI, 0.0);   // exactly opposite: any way back is as good as another
      } else {
        f.angular = vec3f(twist, (s * f.axes).yz);
      }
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
    case ANG_CONE: {
      let tilt = length(f.angular.yz);
      angular = vec3f(violation(f.angular.x, j.limits.x, j.limits.y), f.angular.yz * (max(tilt - j.swing, 0.0) / max(tilt, 1e-9)));
    }
    default: {}
  }
  return JointError(linear, vec4f(angular, f.angular.x));
}

/// All rows of a joint. Slot order as in Joint.lamLin / Joint.lamAng; unused slots stay zero.
struct JointForce {
  cLin: vec3f, lamLin: vec3f, kLin: vec3f, freeLin: vec3<bool>,
  cAng: vec4f, lamAng: vec4f, kAng: vec4f, freeAng: vec4<bool>,
  kSwing: f32,   // couples the two swing rows of a cone in the Hessian
  strain: f32,   // load relative to the strength of the joint, before that bounded it; the joint breaks above 1
}

fn setLinear(out: ptr<function, JointForce>, i: u32, r: Row) {
  (*out).cLin[i] = r.c; (*out).lamLin[i] = r.lambda; (*out).kLin[i] = r.k; (*out).freeLin[i] = r.free;
}
fn setAngular(out: ptr<function, JointForce>, i: u32, r: Row) {
  (*out).cAng[i] = r.c; (*out).lamAng[i] = r.lambda; (*out).kAng[i] = r.k; (*out).freeAng[i] = r.free;
}

/// `approachLin` and `approachAng`: see rows.wgsl, for the slider limit and the angular slots.
fn jointForce(j: Joint, f: JointFrame, alpha: f32, approachLin: f32, approachAng: vec3f) -> JointForce {
  var out: JointForce;
  // Rows of finite stiffness have neither a multiplier nor regularisation (Eq. 7, 16); zeroing both turns the hard row
  // functions into f = k C.
  let hardLin = select(0.0, 1.0, (j.flags & JF_LIN_HARD) != 0u);
  let hardAng = select(0.0, 1.0, (j.flags & JF_ANG_HARD) != 0u);
  let lamLin = select(hardLin * j.lamLin.xyz, j.lamLin.xyz * f.lines, isLocked(j));
  let lamAng = hardAng * j.lamAng.xyz;
  let c0Lin = hardLin * j.c0Lin.xyz;
  let c0Ang = hardAng * j.c0Ang.xyz;
  let alphaLin = gentleAlpha(alpha, length(c0Lin), LINK_REPAIR_MAX);

  for (var i = 0u; i < 3u; i++) {
    if ((j.flags & (JF_LIN_X << i)) != 0u) {
      setLinear(&out, i, hardRow(f.linear[i] - alphaLin * c0Lin[i], j.kLin[i], lamLin[i]));
    }
  }
  if ((j.flags & (JF_LIN_X | JF_SLIDER_LIMIT)) == JF_SLIDER_LIMIT) {
    // Travel is the position of B along A's x axis, the negative of a_x . (pA - pB).
    setLinear(&out, 0u, rangeRow(f.linear.x, -j.limits.w, -j.limits.z, c0Lin.x, alphaLin, j.kLin.x, lamLin.x, approachLin));
  }

  let mode = (j.flags >> JF_ANG_SHIFT) & 3u;
  if (mode == ANG_FIXED || mode == ANG_HINGE) {
    for (var i = select(0u, 1u, mode == ANG_HINGE); i < 3u; i++) {
      setAngular(&out, i, hardRow(f.angular[i] - alpha * c0Ang[i], j.kAng[i], lamAng[i]));
    }
  }
  if (mode == ANG_CONE || (mode == ANG_HINGE && (j.flags & JF_HINGE_LIMIT) != 0u)) {
    setAngular(&out, 0u, rangeRow(f.angular.x, j.limits.x, j.limits.y, c0Ang.x, alpha, j.kAng.x, lamAng.x, approachAng.x));
  }
  if (mode == ANG_CONE) {
    // |t| <= swing for the tilt vector t. The multiplier is a vector as well and Eq. 13 becomes the projection
    //     raw = k t + lambda,    lambda+ = raw max(0, 1 - k swing / |raw|),
    // which is k (|t| - swing) + |lambda| along t once lambda is aligned with it. A scalar multiplier along t / |t| fails: that
    // direction flips where the axes align, and since |t| - swing >= -swing, the force left over from an impact is released ever
    // more slowly the tighter the cone, throwing the limb from side to side.
    let tilt = f.angular.yz - alpha * c0Ang.yz;
    let k = j.kAng.y;
    let raw = k * tilt + lamAng.yz;
    let size = length(raw);
    let share = max(0.0, 1.0 - k * j.swing / max(size, 1e-30));
    let force = share * raw;
    let c = length(tilt) - j.swing;
    out.cAng = vec4f(out.cAng.x, c, c, out.cAng.w);
    out.lamAng = vec4f(out.lamAng.x, force, out.lamAng.w);
    out.freeAng.y = share > 0.0;
    out.freeAng.z = share > 0.0;
    let open = share == 0.0 && all(lamAng.yz == vec2f(0.0));
    let ahead = tilt + approachAng.yz;
    if (!open || length(ahead) > j.swing) {
      // The derivative of the projection: k along raw, k share across it. The latter is the geometric stiffness lambda / |t|.
      let way = select(raw, ahead, open);
      let dir = way / max(length(way), 1e-30);
      let along = select(clampedStiffness(k, 0.0, length(lamAng.yz), c), k, open || share > 0.0);
      let across = k * share;
      out.kAng.y = along * dir.x * dir.x + across * dir.y * dir.y;
      out.kAng.z = along * dir.y * dir.y + across * dir.x * dir.x;
      out.kSwing = (along - across) * dir.x * dir.y;
    }
  }
  if (mode == ANG_HINGE && (j.flags & JF_MOTOR) != 0u) {
    let c = wrapAngle(f.angular.x - j.c0Ang.w) - j.motorSpeed * params.dt;
    let raw = j.kAng.w * c + j.lamAng.w;
    let lambda = clamp(raw, -j.motorMaxTorque, j.motorMaxTorque);
    let k = select(clampedStiffness(j.kAng.w, lambda, j.lamAng.w, c), j.kAng.w, raw == lambda);
    setAngular(&out, 3u, Row(c, lambda, k, raw == lambda));
  }

  // The strength of a joint is a bound as well, on the length of its force and on that of its torque: a weld cannot pass on more than what
  // breaks it. Checked only after the solve, it would hold against anything for one more step, and since an impact is over within a step or
  // two, everything behind it would take the full blow and break too (docs/NUMERICS.md, "Breaking"). The stiffness of an overloaded joint is
  // that of the force it is left with, as for sliding friction; at full stiffness the bodies would be slow to notice that it gives way.
  // The motor's torque acts through the shaft, along the free axis, and does not strain the joint.
  let strain = vec2f(length(out.lamLin) / j.breakForce, length(out.lamAng.xyz) / j.breakTorque);
  let over = max(strain, vec2f(1.0));
  out.lamLin /= over.x;
  out.kLin /= over.x;
  out.lamAng /= vec4f(over.yyy, 1.0);
  out.kAng /= vec4f(over.yyy, 1.0);
  out.kSwing /= over.y;
  if (strain.x > 1.0) { out.freeLin = vec3<bool>(false); }
  if (strain.y > 1.0) { out.freeAng = vec4<bool>(false, false, false, out.freeAng.w); }
  out.strain = max(strain.x, strain.y);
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
      return mat4x3f(-g, -f.swingY, -f.swingZ, vec3f(0.0));
    }
    default: { return mat4x3f(vec3f(0.0), vec3f(0.0), vec3f(0.0), vec3f(0.0)); }
  }
}

/// Diagonal rotational stiffness from the second derivative of the angular rows. Fixed rows have none at C = 0, and the projection of
/// the cone brings its own.
fn jointAngularStiffness(j: Joint, f: JointFrame, lambda: vec4f) -> vec3f {
  let mode = (j.flags >> JF_ANG_SHIFT) & 3u;
  if (mode == ANG_HINGE) {
    // lambda_y a_y.(x_B x x_A) + lambda_z a_z.(x_B x x_A) = x_B . (lambda_y a_z - lambda_z a_y): one vector fixed to each body.
    return leverStiffness(lambda.y * f.axes[2] - lambda.z * f.axes[1], f.xB);
  }
  return vec3f(0.0);
}
