#import "types"
#import "math"
#import "stiffness"
// Constraint rows shared by the primal and dual kernels, so both see the same C and the same lambda+ (Eq. 13).

struct Row {
  c: f32,        // regularised constraint value (Eq. 18)
  lambda: f32,   // clamped lambda+ (Eq. 13)
  k: f32,        // stiffness for the Hessian; 0 keeps the row out of H
  free: bool,    // strictly inside its bounds: the stiffness may ramp
}

/// A small motion: of a body since x^t, or the step that would take it to its inertial target.
struct Motion { p: vec3f, w: vec3f }

// What happens to a one-sided row (contact, rope, limit) that is open: no force now, no multiplier. Algorithm 1 keeps its stiffness in H
// all the same, which slows a body that is leaving. Never keeping it is worse: a body that was pushed out too far falls back through the
// constraint, is pushed out again, and so on for ever while k grows. So an open row stays in H exactly if the way to the
// inertial target of the body being solved would close it. The functions below take the change of C along that way as `approach`; the
// dual step does not use k and passes 0.

/// Eq. 14: the stiffness that would land exactly on the bound. Only used when the rescaling option is on.
fn clampedStiffness(k: f32, bound: f32, lambda: f32, c: f32) -> f32 {
  if ((params.flags & PF_RESCALE) == 0u || c == 0.0) { return k; }
  return min(k, abs((bound - lambda) / c));
}

/// Hard equality.
fn hardRow(c: f32, k: f32, lambda: f32) -> Row {
  return Row(c, k * c + lambda, k, true);
}

/// Hard two-sided inequality lo <= x <= hi with a single signed multiplier: positive on the upper bound, negative on the
/// lower one. `c0` is the signed violation at x^t. At most one side can be active because lo <= hi.
fn rangeRow(x: f32, lo: f32, hi: f32, c0: f32, alpha: f32, k: f32, lambda: f32, approach: f32) -> Row {
  let up = x - hi - alpha * max(c0, 0.0);
  let down = x - lo - alpha * min(c0, 0.0);
  if (k * up + lambda > 0.0) { return Row(up, k * up + lambda, k, true); }
  if (k * down + lambda < 0.0) { return Row(down, k * down + lambda, k, true); }
  if (lambda == 0.0) { return Row(0.0, 0.0, select(0.0, k, up + approach > 0.0 || down + approach < 0.0), false); }
  // Released this iteration: no force, but a row that was pushing still damps the step.
  let c = select(down, up, lambda > 0.0);
  return Row(c, 0.0, clampedStiffness(k, 0.0, lambda, c), false);
}

/// Signed violation of lo <= x <= hi, zero inside.
fn violation(x: f32, lo: f32, hi: f32) -> f32 { return max(x - hi, 0.0) + min(x - lo, 0.0); }

/// Column norms of the second derivative of f . (R r) with respect to a rotation: G = (f r^T + r f^T)/2 - (f . r) I (Sec. 3.5).
/// Symmetric in f and r, so it also serves torque rows written as w . (R x).
fn leverStiffness(f: vec3f, r: vec3f) -> vec3f {
  let fr = dot(f, r);
  return vec3f(
    length(0.5 * (f * r.x + r * f.x) - vec3f(fr, 0.0, 0.0)),
    length(0.5 * (f * r.y + r * f.y) - vec3f(0.0, fr, 0.0)),
    length(0.5 * (f * r.z + r * f.z) - vec3f(0.0, 0.0, fr)));
}

fn outer(a: vec3f, b: vec3f) -> mat3x3f { return mat3x3f(a * b.x, a * b.y, a * b.z); }
fn diagonal(d: vec3f) -> mat3x3f { return mat3x3f(vec3f(d.x, 0.0, 0.0), vec3f(0.0, d.y, 0.0), vec3f(0.0, 0.0, d.z)); }
