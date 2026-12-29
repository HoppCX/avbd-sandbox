#import "types"
#import "math"
#import "turn"
#import "contact_rows"
#import "joint"
#import "spring"
#import "tet"
#import "bend"
#import "solve6"
#import "mesh_corners"
// Algorithm 1, lines 9-20: one block solve for every body of one colour.
//
// f and H are gathered as 3x3 blocks. Nearly every row acts through a point of the body, so contacts, joints, springs and the
// mouse spring all reduce to "force F and stiffness K at lever r" (see addPoint).

struct Slot { color: u32, stabilize: u32 }

/// False in the pipeline for scenes without joints, springs and tetrahedra.
override LINKS: bool = true;

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> poses: array<Pose>;
@group(0) @binding(2) var<storage, read> bodies: array<Body>;
@group(0) @binding(3) var<storage, read> manifolds: array<Manifold>;
@group(0) @binding(4) var<storage, read> joints: array<Joint>;
@group(0) @binding(5) var<storage, read> springs: array<Spring>;
@group(0) @binding(6) var<storage, read> tets: array<Tet>;
@group(0) @binding(7) var<storage, read> adjacency: array<u32>;
@group(0) @binding(8) var<storage, read> order: array<u32>;
@group(1) @binding(0) var<uniform> slot: Slot;

var<private> forceL: vec3f;
var<private> forceA: vec3f;
var<private> hLL: mat3x3f;   // translation -> force
var<private> hAL: mat3x3f;   // translation -> torque
var<private> hAA: mat3x3f;   // rotation -> torque

/// Adds force f at lever r with symmetric point stiffness k: H += [1, [r]x^T]^T k [1, [r]x^T].
fn addPoint(r: vec3f, f: vec3f, k: mat3x3f) {
  forceL += f;
  forceA += cross(r, f);
  let al = mat3x3f(cross(r, k[0]), cross(r, k[1]), cross(r, k[2]));
  let la = transpose(al);
  hLL += k;
  hAL += al;
  hAA += mat3x3f(cross(r, la[0]), cross(r, la[1]), cross(r, la[2]));
}

/// The step that would take the body being solved to its inertial target.
var<private> toTarget: Motion;
/// Displacement since x^t of a body.
fn motionOf(i: u32, pose: Pose) -> Motion {
  return Motion(pose.p.xyz - bodies[i].x0p.xyz, turnSince(bodies[i].x0q, pose.q));
}

/// A contact with a triangle. The point of contact moves with the three corners, each by its weight, and a corner takes that share of the force.
fn addTouch(index: u32, i: u32, alpha: f32) {
  let v = cornersOf(manifolds[index].colliderB & ~TRIANGLE_BIT);
  let bodyA = manifolds[index].bodyA;
  let isA = bodyA == i;
  let a = motionOf(bodyA, poses[bodyA]);
  let corners = mat3x3f(poses[v.x].p.xyz - bodies[v.x].x0p.xyz, poses[v.y].p.xyz - bodies[v.y].x0p.xyz, poses[v.z].p.xyz - bodies[v.z].x0p.xyz);
  let n = manifolds[index].n;
  let t = tangentOf(n);
  let basis = mat3x3f(n, t, cross(n, t));
  let friction = manifolds[index].friction;
  let count = min(manifolds[index].count, 4u);
  for (var c = 0u; c < count; c++) {
    let contact = manifolds[index].c[c];
    let share = select(-dot(contact.rB, vec3f(v == vec3u(i))), 1.0, isA);
    if (share == 0.0) { continue; }
    let r = select(vec3f(0.0), contact.rA, isA);
    let slide = a.p + cross(a.w, contact.rA) - corners * contact.rB;
    let force = contactForce(contact.c0, slide * basis, vec3f(contact.lambdaN, contact.lambdaT, contact.lambdaB),
      vec3f(contact.kN, contact.kT, contact.kB), friction, (contact.feature & CONTACT_STICK) != 0u, alpha,
      select(contact.lambdaN, -1.0, vbdMode()), share * dot(n, toTarget.p + cross(toTarget.w, r)));
    if (force.k.x == 0.0 && force.lambda.x == 0.0) { continue; }
    let k = force.k * (share * share);
    addPoint(r, -share * (basis * force.lambda), mat3x3f(n * k.x, basis[1] * k.y, basis[2] * k.z) * transpose(basis));
  }
}

fn addManifold(index: u32, otherIndex: u32, i: u32, own: Motion, alpha: f32) {
  if (isTriangle(manifolds[index].colliderB)) {
    addTouch(index, i, alpha);
    return;
  }
  let isA = manifolds[index].bodyA == i;
  let other = motionOf(otherIndex, poses[otherIndex]);
  let n = manifolds[index].n;
  let t = tangentOf(n);
  let basis = mat3x3f(n, t, cross(n, t));
  let friction = manifolds[index].friction;
  let side = select(-1.0, 1.0, isA);
  let count = min(manifolds[index].count, 4u);
  for (var c = 0u; c < count; c++) {
    let contact = manifolds[index].c[c];
    let r = select(contact.rB, contact.rA, isA);
    let rOther = select(contact.rA, contact.rB, isA);
    let slide = side * (own.p + cross(own.w, r) - other.p - cross(other.w, rOther));
    let force = contactForce(contact.c0, slide * basis, vec3f(contact.lambdaN, contact.lambdaT, contact.lambdaB),
      vec3f(contact.kN, contact.kT, contact.kB), friction, (contact.feature & CONTACT_STICK) != 0u, alpha,
      select(contact.lambdaN, -1.0, vbdMode()), side * dot(n, toTarget.p + cross(toTarget.w, r)));
    if (force.k.x == 0.0 && force.lambda.x == 0.0) { continue; }
    let scaled = mat3x3f(n * force.k.x, basis[1] * force.k.y, basis[2] * force.k.z);
    addPoint(r, -side * (basis * force.lambda), scaled * transpose(basis));
  }
}

fn addJoint(index: u32, i: u32, pose: Pose, alpha: f32) {
  let j = joints[index];
  if ((j.flags & JF_BROKEN) != 0u) { return; }
  let isA = j.bodyA == i;
  let other = poses[select(j.bodyA, j.bodyB, isA)];
  var frame: JointFrame;
  if (isA) {
    frame = jointFrame(j, pose.p.xyz, pose.q, other.p.xyz, other.q);
  } else {
    frame = jointFrame(j, other.p.xyz, other.q, pose.p.xyz, pose.q);
  }
  let side = select(-1.0, 1.0, isA);
  // Axes that turn with A add -d to its lever arm.
  let armA = select(frame.rA - frame.d, frame.rA, isLocked(j));
  let lever = select(frame.rB, armA, isA);
  let axes = jointAxes(j, frame);
  let row = jointForce(j, frame, alpha, side * dot(frame.axes[0], toTarget.p + cross(toTarget.w, lever)), side * (toTarget.w * axes).xyz);

  let lines = frame.lines;
  let pull = lines * row.lamLin;
  let scaled = mat3x3f(lines[0] * row.kLin.x, lines[1] * row.kLin.y, lines[2] * row.kLin.z);
  addPoint(lever, -side * pull, scaled * transpose(lines));

  forceA -= side * (axes * row.lamAng);
  hAA += mat4x3f(axes[0] * row.kAng.x, axes[1] * row.kAng.y + axes[2] * row.kSwing, axes[2] * row.kAng.z + axes[1] * row.kSwing,
    axes[3] * row.kAng.w) * transpose(axes);
  hAA += diagonal(leverStiffness(pull, select(frame.rB, frame.rA, isA)) + jointAngularStiffness(j, frame, row.lamAng));
}

fn addSpring(index: u32, i: u32, pose: Pose, alpha: f32) {
  let s = springs[index];
  if ((s.flags & SF_BROKEN) != 0u) { return; }
  let isA = s.bodyA == i;
  let other = poses[select(s.bodyA, s.bodyB, isA)];
  var f: SpringForce;
  if (isA) {
    f = springForce(s, pose.p.xyz, pose.q, other.p.xyz, other.q, alpha, toTarget, Motion());
  } else {
    f = springForce(s, other.p.xyz, other.q, pose.p.xyz, pose.q, alpha, Motion(), toTarget);
  }
  let side = select(-1.0, 1.0, isA);
  let r = select(f.rB, f.rA, isA);
  // Columns of (I - n n^T) have norm sqrt(1 - n_c^2).
  let sideways = f.sideways * sqrt(max(vec3f(1.0) - f.n * f.n, vec3f(0.0)));
  addPoint(r, -side * f.lambda * f.n, outer(f.n, f.n * f.k) + diagonal(sideways));
  hAA += diagonal(leverStiffness(f.lambda * f.n, r));
}

fn addTet(index: u32, i: u32) {
  let t = tets[index];
  let shape = tetShape(t, poses[t.v.x].p.xyz, poses[t.v.y].p.xyz, poses[t.v.z].p.xyz, poses[t.v.w].p.xyz);
  var corner = 0u;
  for (var c = 1u; c < 4u; c++) { if (t.v[c] == i) { corner = c; } }
  let g = tetGradient(t, corner);
  let gg = dot(g, g);
  let dj = shape.cof * g;
  let fg = shape.f * g;
  // det F is linear in each vertex, so the volumetric row has no second-derivative term.
  forceL -= t.volume * (t.mu * fg + (t.k * (shape.j - 1.0) - t.mu) * dj);
  hLL += t.volume * (diagonal(vec3f(t.mu * gg)) + outer(dj, t.k * dj));
  if (t.damping > 0.0) {
    // Stiffness-proportional damping; t.damping is a time in seconds. The rates are those of the Green strain, sym(F^T dF/dt),
    // and of det F. Both vanish for rigid motion, so a falling or spinning body is not slowed down.
    let before = tetShape(t, bodies[t.v.x].x0p.xyz, bodies[t.v.y].x0p.xyz, bodies[t.v.z].x0p.xyz, bodies[t.v.w].x0p.xyz);
    let change = transpose(shape.f) * (shape.f - before.f);
    let strainRate = change + transpose(change);
    let eta = t.volume * t.damping * params.invDt;
    forceL -= eta * (t.mu * (shape.f * (strainRate * g)) + t.k * (shape.j - before.j) * dj);
    hLL += eta * (t.mu * (gg * (shape.f * transpose(shape.f)) + outer(fg, fg)) + outer(dj, t.k * dj));
  }
}

/// E = k/2 |s|^2 + k d/2h |s - s^t|^2 with s = sum w_i x_i, see bend.wgsl. Quadratic, so the block is exact.
fn addBend(index: u32, i: u32) {
  let b = tets[index];
  if (bendTorn(b)) { return; }
  let w = bendWeights(b);
  if (((bodies[b.v.x].flags | bodies[b.v.y].flags | bodies[b.v.z].flags | bodies[b.v.w].flags) & BF_DEAD) != 0u) { return; }
  // The weights add up to zero, so it can be summed from the first vertex on, where far from the origin fewer digits are lost.
  let x = poses[b.v.x].p.xyz;
  let xt = bodies[b.v.x].x0p.xyz;
  let sum = w.y * (poses[b.v.y].p.xyz - x) + w.z * (poses[b.v.z].p.xyz - x) + w.w * (poses[b.v.w].p.xyz - x);
  let before = w.y * (bodies[b.v.y].x0p.xyz - xt) + w.z * (bodies[b.v.z].x0p.xyz - xt) + w.w * (bodies[b.v.w].x0p.xyz - xt);
  let k = bendStiffness(b);
  let rate = k * bendDamping(b) * params.invDt;
  let own = dot(w, vec4f(b.v == vec4u(i)));
  forceL -= own * (k * sum + rate * (sum - before));
  hLL += diagonal(vec3f((k + rate) * own * own));
}

/// The mouse spring: an isotropic damped spring to a world point whose force saturates at grabMaxForce.
fn addGrab(i: u32, pose: Pose) {
  let r = qrot(pose.q, params.grabAnchor);
  let before = bodies[i].x0p.xyz + qrot(bodies[i].x0q, params.grabAnchor);
  let point = pose.p.xyz + r;
  let damp = params.grabDamping * params.invDt;
  let f = -params.grabStiffness * (point - params.grabTarget) - damp * (point - before);
  let scale = min(1.0, params.grabMaxForce / max(length(f), 1e-9));
  addPoint(r, scale * f, diagonal(vec3f(scale * (params.grabStiffness + damp))));
  hAA += diagonal(leverStiffness(scale * f, r));
  if (params.grabTurnX > 1.0) { return; }
  // The hand that turns it: a critically damped spring on the rotation, 3 Hz whatever the body weighs.
  let v = vec3f(params.grabTurnX, params.grabTurnY, params.grabTurnZ);
  let aim = vec4f(v, sqrt(max(1.0 - dot(v, v), 0.0)));
  let wanted = select(aim, -aim, dot(aim, pose.q) < 0.0);     // the short way round
  let moment = dot(bodies[i].inertia.xyz, vec3f(1.0 / 3.0));
  let stiff = moment * TURN_RATE * TURN_RATE;
  let brake = 2.0 * moment * TURN_RATE * params.invDt;
  forceA -= stiff * turnSince(wanted, pose.q) + brake * turnSince(bodies[i].x0q, pose.q);
  hAA += diagonal(vec3f(stiff + brake));
}
const TURN_RATE: f32 = 18.85;   // rad/s

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let at = order[slot.color] + gid.x;
  if (at >= order[32u + slot.color]) { return; }
  let i = order[64u + at];
  let body = bodies[i];
  let pose = poses[i];
  let inertial = body.x0p.w * params.invDt * params.invDt;
  let particle = (body.flags & BF_PARTICLE) != 0u;
  let alpha = select(linkAlpha(), 0.0, slot.stabilize != 0u);
  let alphaOfContacts = select(contactAlpha(), 0.0, slot.stabilize != 0u);

  let own = motionOf(i, pose);
  let free = select(body.yr.xyz - own.w, vec3f(0.0), particle);
  toTarget = Motion(body.yp.xyz - pose.p.xyz, free);

  // Links are functions of the pose. Their rows are gathered in terms of a small turn of the body where it is now, and then
  // expressed through the rotation vector of the step.
  var linkBegin = 0u;
  var linkEnd = 0u;
  if (LINKS) {
    linkBegin = adjacency[params.adjStaticOffsets + i];
    linkEnd = adjacency[params.adjStaticOffsets + i + 1u];
  }
  if (linkBegin < linkEnd || params.grabBody == i) {
    let turn = turnJacobian(own.w);
    toTarget.w = turn * free;
    if (LINKS) {
      for (var e = linkBegin; e < linkEnd; e++) {
        let entry = adjacency[params.adjStaticEntries + e];
        let index = entry & ADJ_INDEX_MASK;
        switch (entry >> ADJ_TAG_SHIFT) {
          case ADJ_JOINT: { addJoint(index, i, pose, alpha); }
          case ADJ_SPRING: { addSpring(index, i, pose, alpha); }
          case ADJ_TET: { addTet(index, i); }
          default: { addBend(index, i); }
        }
      }
    }
    if (params.grabBody == i) { addGrab(i, pose); }
    let back = transpose(turn);
    forceA = back * forceA;
    hAL = back * hAL;
    hAA = back * hAA * turn;
    toTarget.w = free;
  }

  forceL += inertial * toTarget.p;
  hLL += diagonal(vec3f(inertial));
  if (!particle) {
    // At x^t. A turn leaves the inertia about its own axis alone, so 1/2 r I r / h^2 is exactly the kinetic energy of the step.
    let axes = qmat(body.x0q);
    let moments = body.inertia.xyz * (params.invDt * params.invDt);
    let inertia = mat3x3f(axes[0] * moments.x, axes[1] * moments.y, axes[2] * moments.z) * transpose(axes);
    hAA += inertia;
    forceA += inertia * free;
  }
  let contactEnd = adjacency[params.adjContactOffsets + i + 1u];
  for (var e = adjacency[params.adjContactOffsets + i]; e < contactEnd; e++) {
    let entry = params.adjContactEntries + 2u * e;
    addManifold(adjacency[entry], adjacency[entry + 1u], i, own, alphaOfContacts);
  }

  var step: Step6;
  if (particle) {
    step.linear = solve3(hLL, forceL);
  } else {
    step = solve6(hLL, hAL, hAA, forceL, forceA);
  }
  // A body whose system overflowed keeps its pose for this iteration, as VBD does for a block it cannot invert.
  if (!sane(step.linear) || !sane(step.angular) || dot(step.linear, step.linear) + dot(step.angular, step.angular) > 1e12) { step = Step6(); }

  var next = Pose(vec4f(pose.p.xyz + step.linear, pose.p.w), pose.q);
  if (!particle) {
    let turned = own.w + step.angular;
    let back = holdTurn(turned, body.yr.xyz);
    next.p -= vec4f(step.follow * back, 0.0);
    next.q = qexp(body.x0q, turned + back);
  }
  // Jacobi bodies may touch each other, so they write to the scratch half until the whole bucket is done (lines 22-24).
  let scratch = arrayLength(&poses) / 2u;
  poses[select(i, scratch + i, slot.color == JACOBI_COLOR)] = next;
}
