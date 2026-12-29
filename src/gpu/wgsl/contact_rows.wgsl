#import "rows"
// Contacts (Sec. 3.3), linearised about x^t: C = C0' + basis . (relative displacement of the witness points).

struct ContactForce {
  c: vec3f,        // (n, t, b)
  lambda: vec3f,   // clamped lambda+
  k: vec3f,        // stiffness for the Hessian
  slip: bool,      // friction was clamped to the cone
}

/// Friction is bounded by mu times `coneLoad`. The primal step passes the multiplier of the last dual update, because with lambda_n+
/// the bound would jump about within a sweep; the dual step passes a negative value to use the normal force it has just found. With Eq. 14
/// it is lambda_n+ always: a normal row that has come loose is then hardly stiff, and friction that outlives the pressure would shoot light bodies away.
fn contactForce(
  c0: vec3f, delta: vec3f, lambda: vec3f, k: vec3f, friction: vec2f, sticking: bool, wanted: f32, coneLoad: f32, approach: f32,
) -> ContactForce {
  // Errors inside the slop band are regularised like penetration, a real gap is kept in full, and what is deeper than a contact at rest is
  // repaired as fast as the errors of other constraints, within reason (docs, "Regularisation").
  let alpha = gentleAlpha(wanted, c0.x, CONTACT_REPAIR_MAX);
  let extra = min(REPAIR_SPEED * params.dt, (alpha - min(alpha, linkAlpha())) * max(c0.x - DEEP_PENETRATION, 0.0));
  let c = vec3f(c0.x - alpha * max(c0.x, -params.contactSlop) + extra, (1.0 - alpha) * c0.yz) + delta;
  let normal = min(k.x * c.x + lambda.x, LAMBDA_MAX);
  if (normal <= 0.0 && lambda.x == 0.0) {
    // Open, see rows.wgsl.
    return ContactForce(c, vec3f(0.0), vec3f(select(0.0, k.x, c.x + approach > 0.0), 0.0, 0.0), false);
  }
  var out = ContactForce(c, vec3f(max(normal, 0.0), 0.0, 0.0), vec3f(k.x, 0.0, 0.0), false);
  if (normal < 0.0) { out.k.x = clampedStiffness(k.x, 0.0, lambda.x, c.x); }

  let rescale = (params.flags & PF_RESCALE) != 0u;
  let load = select(coneLoad, out.lambda.x, rescale || coneLoad < 0.0);
  let bound = select(friction.y, friction.x, sticking) * load;   // frictionScale is already in `friction`
  if (bound <= 0.0) {
    out.slip = out.lambda.x > 0.0;   // frictionless
    return out;
  }
  let raw = k.yz * c.yz + lambda.yz;
  let size = length(raw);
  if (size <= bound) {
    out.lambda = vec3f(out.lambda.x, raw);
    out.k = vec3f(out.k.x, k.yz);
    return out;
  }
  // The secant stiffness of the clamped force. With the full k_t a sliding block would need dozens of iterations to notice its
  // friction. Eq. 14 divides only the change of the force by C, which leaves a contact that keeps sliding without any
  // stiffness, and its friction then overshoots and drives the body.
  let held = raw * (bound / size);
  let secant = bound / max(length(c.yz), 1e-20);
  out.lambda = vec3f(out.lambda.x, held);
  out.k = vec3f(out.k.x, min(k.yz, vec2f(secant)));
  out.slip = true;
  return out;
}
