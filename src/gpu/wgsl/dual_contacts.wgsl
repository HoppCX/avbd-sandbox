#import "types"
#import "math"
#import "contact_rows"
#import "mesh_corners"
// Algorithm 1, lines 26-35, for contacts.

/// True in the pipeline used for the last iteration of a step, the only one that decides whether a contact holds or slides. Earlier
/// iterations do not know the normal force yet and would release a box that rests between the two friction angles.
override LAST: bool = false;

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> counters: array<u32>;
@group(0) @binding(2) var<storage, read_write> manifolds: array<Manifold>;
@group(0) @binding(3) var<storage, read> poses: array<Pose>;
@group(0) @binding(4) var<storage, read> bodies: array<Body>;
@group(0) @binding(5) var<storage, read> adjacency: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let m = gid.x;
  if (m >= min(counters[CNT_MANIFOLDS], params.manifoldCapacity)) { return; }
  let a = manifolds[m].bodyA;
  let b = manifolds[m].bodyB;
  let pA = poses[a].p.xyz - bodies[a].x0p.xyz;
  let pB = poses[b].p.xyz - bodies[b].x0p.xyz;
  let wA = turnSince(bodies[a].x0q, poses[a].q);
  let wB = turnSince(bodies[b].x0q, poses[b].q);
  let onTriangle = isTriangle(manifolds[m].colliderB);
  var corners = mat3x3f();
  if (onTriangle) {
    let v = cornersOf(manifolds[m].colliderB & ~TRIANGLE_BIT);
    corners = mat3x3f(pB, poses[v.y].p.xyz - bodies[v.y].x0p.xyz, poses[v.z].p.xyz - bodies[v.z].x0p.xyz);
  }
  let n = manifolds[m].n;
  let t = tangentOf(n);
  let basis = mat3x3f(n, t, cross(n, t));
  let friction = manifolds[m].friction;
  let unit = manifolds[m].massScale;
  let count = min(manifolds[m].count, 4u);
  for (var c = 0u; c < count; c++) {
    var contact = manifolds[m].c[c];
    var slide = (pA - pB) + (cross(wA, contact.rA) - cross(wB, contact.rB));
    if (onTriangle) { slide = pA + cross(wA, contact.rA) - corners * contact.rB; }
    let sticking = (contact.feature & CONTACT_STICK) != 0u;
    let force = contactForce(contact.c0, slide * basis, vec3f(contact.lambdaN, contact.lambdaT, contact.lambdaB),
      vec3f(contact.kN, contact.kT, contact.kB), friction, sticking, contactAlpha(), -1.0, 0.0);
    contact.lambdaN = force.lambda.x;
    contact.lambdaT = force.lambda.y;
    contact.lambdaB = force.lambda.z;
    if (!vbdMode() && force.lambda.x > 0.0) {
      contact.kN = rampHard(contact.kN, unit, force.c.x);
      if (!force.slip) {
        // One stiffness for both tangents, so friction does not depend on how the basis happens to lie.
        contact.kT = rampHard(contact.kT, unit, length(force.c.yz));
        contact.kB = contact.kT;
      }
    }
    // Exceeding mu_s switches to mu_d, dropping below that switches back (Sec. 3.3). Open contacts count as sticking, so that the
    // next touch starts with static friction.
    if (LAST) { contact.feature = select(contact.feature | CONTACT_STICK, contact.feature & ~CONTACT_STICK, force.slip); }
    manifolds[m].c[c] = contact;
  }
}
