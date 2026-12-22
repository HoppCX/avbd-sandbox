#import "rows"
// Distance rows: springs, ropes and rods.

struct SpringForce {
  n: vec3f,        // unit vector from B's anchor to A's: dC/dpA
  rA: vec3f,
  rB: vec3f,
  c: f32,
  lambda: f32,     // tension, positive when pulling the anchors together
  k: f32,          // stiffness along n for the Hessian
  sideways: f32,   // |lambda| / length, the geometric stiffness across n
  free: bool,
}

/// `aheadA` and `aheadB` are the steps of the bodies to their inertial targets, zero for the one that is not being solved (rows.wgsl).
fn springForce(s: Spring, pA: vec3f, qA: vec4f, pB: vec3f, qB: vec4f, alpha: f32, aheadA: Motion, aheadB: Motion) -> SpringForce {
  var f: SpringForce;
  f.rA = qrot(qA, s.rA);
  f.rB = qrot(qB, s.rB);
  let d = (pA - pB) + (f.rA - f.rB);
  let len = length(d);
  // Coincident anchors have no direction; any unit vector will do, the diagonal below keeps the step finite.
  f.n = select(vec3f(0.0, 1.0, 0.0), d / max(len, 1e-9), len > 1e-9);
  let error = len - s.rest;
  let mode = s.flags & 255u;
  if (mode == SF_SPRING) {
    // Damping resists the change of length since x^t. As a potential c / 2h (len - len^t)^2 it can only remove energy.
    let damp = s.damping * params.invDt;
    f.c = error;
    f.lambda = s.k * error + damp * (error - s.c0);
    f.k = s.k + damp;
    f.free = true;
  } else {
    var r: Row;
    if (mode == SF_ROPE) {
      let approach = dot(f.n, (aheadA.p + cross(aheadA.w, f.rA)) - (aheadB.p + cross(aheadB.w, f.rB)));
      r = rangeRow(error, -3e38, 0.0, s.c0, alpha, s.k, s.lambda, approach);
    } else {
      r = hardRow(error - alpha * s.c0, s.k, s.lambda);
    }
    f.c = r.c; f.lambda = r.lambda; f.k = r.k; f.free = r.free;
  }
  // The cap only matters when a spring is crushed to nothing, where |lambda| / len has no limit.
  f.sideways = min(abs(f.lambda) / max(len, 1e-9), max(f.k, abs(f.lambda) / max(s.rest, 1e-3)));
  return f;
}
