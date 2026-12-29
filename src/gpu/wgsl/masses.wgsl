#import "types"
// Effective masses, from which every stiffness unit S = m_eff / h^2 follows. Uses the globals `params` and `bodies`.

fn inverseMass(i: u32) -> f32 {
  let m = bodies[i].x0p.w;
  return select(0.0, 1.0 / m, m > 0.0);
}

/// Mean principal moment, as if the body were a sphere: the unit must not depend on the direction of a row.
fn inverseInertia(i: u32) -> f32 {
  let mean = dot(bodies[i].inertia.xyz, vec3f(1.0 / 3.0));
  return select(0.0, 1.0 / mean, mean > 0.0);
}

/// 1 / (w h^2), and 0 when nothing can move.
fn unitOf(inverse: f32) -> f32 { return select(0.0, params.invDt * params.invDt / inverse, inverse > 0.0); }
