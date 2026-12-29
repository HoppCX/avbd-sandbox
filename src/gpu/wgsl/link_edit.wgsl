#import "types"
#import "math"
#import "exclusions"
#import "break_log"
// Edits of joints and springs that need the current poses, which only the GPU knows: cutting, clearing up after removed bodies,
// and fitting a new link to where its two bodies are at this moment. And one that the CPU works out: the mass that hangs on each link.

struct Edit {
  a: vec3f, index: u32,    // cut: corners of the blade; attach: which joint or spring
  b: vec3f, d: f32,        // attach: b and d are the frame of the joint, a rotation in the world
  c: vec3f, _p1: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<uniform> edit: Edit;
@group(0) @binding(2) var<storage, read> poses: array<Pose>;
@group(0) @binding(3) var<storage, read> bodies: array<Body>;
@group(0) @binding(4) var<storage, read_write> joints: array<Joint>;
@group(0) @binding(5) var<storage, read_write> springs: array<Spring>;
@group(0) @binding(6) var<storage, read> masses: array<f32>;   // joints, then springs
@group(0) @binding(7) var<storage, read_write> adjacency: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> breaks: array<atomic<u32>>;

const REF_ACCELERATION: f32 = $REF_ACCELERATION;

fn anchor(body: u32, local: vec3f) -> vec3f { return poses[body].p.xyz + qrot(poses[body].q, local); }
fn dynamic(body: u32) -> bool { return (bodies[body].flags & BF_DYNAMIC) != 0u; }
fn dead(body: u32) -> bool { return (bodies[body].flags & BF_DEAD) != 0u; }

/// Does the segment p q pass through the triangle a b c, from either side?
fn crossesBlade(p: vec3f, q: vec3f) -> bool {
  let n = cross(edit.b - edit.a, edit.c - edit.a);
  let hp = dot(n, p - edit.a);
  let hq = dot(n, q - edit.a);
  if (hp * hq > 0.0 || hp == hq) { return false; }
  let x = mix(p, q, hp / (hp - hq));
  let u = dot(n, cross(edit.b - edit.a, x - edit.a));
  let v = dot(n, cross(edit.c - edit.b, x - edit.b));
  let w = dot(n, cross(edit.a - edit.c, x - edit.c));
  return min(u, min(v, w)) >= 0.0;
}

fn breakJoint(i: u32) {
  if ((joints[i].flags & JF_BROKEN) != 0u) { return; }
  joints[i].flags |= JF_BROKEN;
  endExclusion(joints[i]);
}

/// Fresh exclusion lists know nothing of the joints that are broken.
@compute @workgroup_size(64)
fn settleExclusions(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x < params.jointCount && (joints[gid.x].flags & JF_BROKEN) != 0u) { endExclusion(joints[gid.x]); }
}

@compute @workgroup_size(64)
fn cutJoints(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.jointCount) { return; }
  let j = joints[gid.x];
  // A joint has no length of its own. What one sees of it is the way from one centre over the anchor to the other centre. The
  // centre of a static body can be anywhere and is left out.
  let middle = anchor(j.bodyA, j.rA);
  if ((dynamic(j.bodyA) && crossesBlade(poses[j.bodyA].p.xyz, middle)) || (dynamic(j.bodyB) && crossesBlade(middle, poses[j.bodyB].p.xyz))) {
    if ((j.flags & JF_BROKEN) == 0u) { logBreak(gid.x); }
    breakJoint(gid.x);
  }
}

@compute @workgroup_size(64)
fn cutSprings(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.springCount) { return; }
  let s = springs[gid.x];
  if ((s.flags & SF_BROKEN) == 0u && crossesBlade(anchor(s.bodyA, s.rA), anchor(s.bodyB, s.rB))) {
    springs[gid.x].flags = s.flags | SF_BROKEN;
    logBreak(LOG_SPRING | gid.x);
  }
}

@compute @workgroup_size(64)
fn reapJoints(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x < params.jointCount && (dead(joints[gid.x].bodyA) || dead(joints[gid.x].bodyB))) { breakJoint(gid.x); }
}

@compute @workgroup_size(64)
fn reapSprings(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x < params.springCount && (dead(springs[gid.x].bodyA) || dead(springs[gid.x].bodyB))) { springs[gid.x].flags |= SF_BROKEN; }
}

/// The joint arrives with B's anchor. A is held at the same world point, and with the same frame, so nothing jumps.
@compute @workgroup_size(1)
fn attachJoint() {
  let a = joints[edit.index].bodyA;
  let b = joints[edit.index].bodyB;
  let r = (poses[b].p.xyz - poses[a].p.xyz) + qrot(poses[b].q, joints[edit.index].rB);
  joints[edit.index].rA = qrotInv(poses[a].q, r);
  let frame = vec4f(edit.b, edit.d);
  joints[edit.index].qA = qmul(qconj(poses[a].q), frame);
  joints[edit.index].qB = qmul(qconj(poses[b].q), frame);
}

@compute @workgroup_size(1)
fn attachSpring() {
  let s = springs[edit.index];
  springs[edit.index].rest = max(distance(anchor(s.bodyA, s.rA), anchor(s.bodyB, s.rB)), 0.02);
}

@compute @workgroup_size(1)
fn untieJoint() { breakJoint(edit.index); }

/// The mean force follows slowly. A link that has more to hold from now on expects that load at once.
fn expected(meanForce: f32, before: f32, now: f32) -> f32 { return select(meanForce, max(meanForce, REF_ACCELERATION * now), now > before); }

@compute @workgroup_size(64)
fn weighJoints(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.jointCount) { return; }
  let now = masses[gid.x];
  let j = joints[gid.x];
  if ((j.flags & JF_LIN_HARD) != 0u) { joints[gid.x].stiffLin = expected(j.stiffLin, j.mass, now); }
  joints[gid.x].mass = now;
}

@compute @workgroup_size(64)
fn weighSprings(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.springCount || (springs[gid.x].flags & 255u) == SF_SPRING) { return; }
  let now = masses[params.jointCount + gid.x];
  springs[gid.x].damping = expected(springs[gid.x].damping, springs[gid.x].stiffness, now);
  springs[gid.x].stiffness = now;
}
