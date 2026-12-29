// The turn of a body within a step, as a rotation vector r since x^t: the unknown of the solve. Inertia is quadratic and contacts are linear in it,
// so a step cannot create energy (docs/ARCHITECTURE.md, "Rotations"). The $ constants come from NUMERICS in src/sim/defaults.ts.

const FREE_TURN_MAX: f32 = $FREE_TURN_MAX;
const TURN_MAX: f32 = $TURN_MAX;

/// The J with qexp(q, r + d) = qexp(qexp(q, r), J d) for small d: how the body turns in the world when r changes.
fn turnJacobian(r: vec3f) -> mat3x3f {
  let t2 = dot(r, r);
  // Both series stop at an error of 1e-6 for |r| = 1; beyond, the closed forms no longer cancel.
  var a = 0.5 + t2 * (-1.0 / 24.0 + t2 * (1.0 / 720.0 - t2 / 40320.0));
  var b = 1.0 / 6.0 + t2 * (-1.0 / 120.0 + t2 * (1.0 / 5040.0 - t2 / 362880.0));
  if (t2 > 1.0) {
    let t = sqrt(t2);
    a = (1.0 - cos(t)) / t2;
    b = (1.0 - sin(t) / t) / t2;
  }
  let along = b * r;
  let d = 1.0 - b * t2;
  return mat3x3f(
    vec3f(d, a * r.z, -a * r.y) + along * r.x,
    vec3f(-a * r.z, d, a * r.x) + along * r.y,
    vec3f(a * r.y, -a * r.x, d) + along * r.z);
}

/// What has to be added to r so that it stays within TURN_MAX of the free turn of the step. Constraints may stop that turn anywhere on its way, the
/// segment [0, free], but not lead further off it. This set is convex and holds both ends, so staying in it can only take energy away.
fn holdTurn(r: vec3f, free: vec3f) -> vec3f {
  let off = r - free * saturate(dot(r, free) / max(dot(free, free), 1e-20));
  return off * min(0.0, TURN_MAX / max(length(off), 1e-20) - 1.0);
}
