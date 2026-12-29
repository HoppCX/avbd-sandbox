// A bend element (BendDesc) in the words of a Tet, see BEND in src/gpu/layout.ts: the weights of its vertices are dm0 and volume, stiffness and
// damping dm1.xy, the springs it lies on dm1.z and mu, as numbers, -1 for none. Needs a binding `springs`.

fn bendWeights(b: Tet) -> vec4f { return vec4f(b.dm0, b.volume); }
fn bendStiffness(b: Tet) -> f32 { return b.dm1.x; }
fn bendDamping(b: Tet) -> f32 { return b.dm1.y; }

fn isBroken(spring: f32) -> bool { return spring >= 0.0 && (springs[u32(max(spring, 0.0))].flags & SF_BROKEN) != 0u; }
/// It ends with the first of its springs: what is torn does not resist bending.
fn bendTorn(b: Tet) -> bool { return isBroken(b.dm1.z) || isBroken(b.mu); }
