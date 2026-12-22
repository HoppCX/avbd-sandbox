// How far a body can get during one span of time. Shared by the margin pass and the AABB pass, which must agree.
#import "types"

/// Travel is capped at this many body radii. At 60 Hz a 5 cm bullet is swept exactly up to 96 m/s. The cap keeps one exploding
/// body from overlapping the whole world.
const MAX_TRAVEL: f32 = 32.0;
/// Resting contacts are looked for slightly before surfaces touch, so that they survive jitter: 1 % of the radius, at most 2 cm.
const BASE_SKIN: f32 = 0.01;
const MAX_BASE_SKIN: f32 = 0.02;

/// All components finite and below 1e9 in magnitude. Works on the bits, because shader compilers may assume that NaN and infinity do
/// not occur and fold ordinary comparisons away.
fn sane(v: vec3f) -> bool {
  return all((bitcast<vec3u>(v) & vec3u(0x7fffffffu)) < vec3u(0x4e6e6b28u));
}
fn saneVelocity(v: Velocity) -> bool { return sane(v.lin.xyz) && sane(v.ang.xyz); }

struct Motion {
  shift: vec3f,            // displacement of the centre of mass over the span, signed
  skin: f32,               // resting margin
  turn: f32,               // rotation angle over the span, at most 2: a point at distance r then moves at most turn * r
}

/// span > 0 looks ahead (inertial target of Eq. 2: x + h v + h^2 g), span < 0 looks back along the velocity.
fn bodyMotion(b: Body, v: Velocity, gravity: vec3f, span: f32) -> Motion {
  var m = Motion(vec3f(0.0), 0.0, 0.0);
  if ((b.flags & (BF_DYNAMIC | BF_KINEMATIC)) == 0u || !saneVelocity(v)) { return m; }
  let radius = b.inertia.w;
  m.shift = v.lin.xyz * span;
  if ((b.flags & BF_DYNAMIC) != 0u) {
    if (span > 0.0) { m.shift += gravity * (b.yp.w * span * span); }
    m.skin = min(BASE_SKIN * radius, MAX_BASE_SKIN);
  }
  let travel = length(m.shift);
  if (travel > MAX_TRAVEL * radius) { m.shift *= MAX_TRAVEL * radius / travel; }
  if ((b.flags & BF_PARTICLE) == 0u) { m.turn = min(length(v.ang.xyz) * abs(span), 2.0); }
  return m;
}
