// The one place that decides how large a penalty stiffness starts, decays and grows (Eq. 10, 12, 16, 19).
// The rule is specified in docs/ARCHITECTURE.md, "Units of k and beta"; docs/NUMERICS.md has the experiments behind it.
// Uses the global `params: Params`. The $ constants come from NUMERICS in src/sim/defaults.ts, which the CPU solver shares.

const REF_ACCELERATION: f32 = $REF_ACCELERATION;
const CONTACT_REF_ACCELERATION: f32 = $CONTACT_REF_ACCELERATION;
const HELD_ACCELERATION_MIN: f32 = $HELD_ACCELERATION_MIN;
const HELD_ACCELERATION_MAX: f32 = $HELD_ACCELERATION_MAX;
const LOAD_TIME: f32 = $LOAD_TIME;
/// Stiffness of a locked joint across its load, as a share of that along it.
const ACROSS_SHARE: f32 = $ACROSS_SHARE;
const RAMP_LENGTH: f32 = $RAMP_LENGTH;
const DEEP_PENETRATION: f32 = $DEEP_PENETRATION;
const REPAIR_SPEED: f32 = $REPAIR_SPEED;
const CONTACT_REPAIR_MAX: f32 = $CONTACT_REPAIR_MAX;
const LINK_REPAIR_MAX: f32 = $LINK_REPAIR_MAX;
const CONTACT_WARM_CAP: f32 = $CONTACT_WARM_CAP;
const JOINT_WARM_CAP: f32 = $JOINT_WARM_CAP;
/// "Bounding the Dual Variables" (Sec. 4), N or N m.
const LAMBDA_MAX: f32 = $LAMBDA_MAX;

fn vbdMode() -> bool { return (params.flags & PF_VBD) != 0u; }

/// Stiffness at which the force `load` causes an error of `acceleration` h^2.
fn loadUnit(load: f32, acceleration: f32) -> f32 { return abs(load) * params.invDt * params.invDt / acceleration; }

/// Stiffness at which a link holds what hangs on it: m / h^2 for the mass m, unless the mean force it carries says that it must be more
/// or less. The momentary force must not enter, because stiffness that follows its noise pumps energy.
fn heldUnit(mass: f32, meanForce: f32) -> f32 {
  let held = max(meanForce / HELD_ACCELERATION_MAX, min(mass, meanForce / HELD_ACCELERATION_MIN));
  return held * params.invDt * params.invDt;
}
fn runningMean(mean: f32, now: f32) -> f32 { return mean + (now - mean) * min(1.0, params.dt / LOAD_TIME); }

/// Eq. 19 for a hard row. `unit` is its base unit S raised by a share for what it has to hold.
/// `limit` bounds what is carried over.
fn warmHard(k: f32, unit: f32, limit: f32) -> f32 {
  if (vbdMode()) { return params.vbdStiffness; }
  return min(params.kMax, max(params.kStart * unit, min(params.gamma * k, limit)));
}

/// Eq. 19 for a row of finite stiffness k*.
fn warmSoft(k: f32, unit: f32, kStar: f32) -> f32 {
  if (vbdMode()) { return kStar; }
  return min(kStar, max(params.kStart * unit, params.gamma * k));
}

/// Eq. 12. `c` is the error of the row in metres, radians or volume strain.
fn rampHard(k: f32, unit: f32, c: f32) -> f32 {
  return min(params.kMax, k + params.beta * unit * abs(c) / RAMP_LENGTH);
}

/// Eq. 16.
fn rampSoft(k: f32, unit: f32, c: f32, kStar: f32) -> f32 { return min(kStar, rampHard(k, unit, c)); }

/// Eq. 19: alpha is applied too, so the push that repairs old error is not carried into the next step.
fn warmLambda(alpha: f32) -> f32 { return alpha * params.gamma; }

/// Eq. 18. With post-stabilisation the main solve only prevents new error (Section 6). Plain VBD has no multiplier that would
/// hold what regularisation ignores, so it always sees the full error.
fn alphaInEffect(alpha: f32) -> f32 {
  if (vbdMode()) { return 0.0; }
  return select(alpha, 1.0, (params.flags & PF_POST_STABILIZE) != 0u);
}
/// The same for an error so large that it is repaired at `most` m/s and no faster. 0 is taken at its word, as in Fig. 15: all of the error at once. So does
/// plain VBD, and the sweep that ends post-stabilisation, which gives bodies no speed.
fn gentleAlpha(alpha: f32, error: f32, most: f32) -> f32 {
  if (alpha <= 0.0) { return 0.0; }
  return max(alpha, 1.0 - most * params.dt / max(abs(error), 1e-20));
}
fn linkAlpha() -> f32 { return alphaInEffect(params.alpha); }
/// Not quite 0: bodies that start inside each other are never to be thrown apart.
fn contactAlpha() -> f32 { return select(max(alphaInEffect(params.contactAlpha), 1e-6), 0.0, vbdMode()); }
