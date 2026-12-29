// Speculative margin per body: an isotropic bound on how far any of its surface points moves this substep. Also the motion itself, by which the
// narrowphase finds out where two bodies will meet.
// A pass of its own, because a body can own many colliders and only one invocation may write its pose.
#import "bvh_motion"

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> bodies: array<Body>;
@group(0) @binding(2) var<storage, read> velocities: array<Velocity>;
@group(0) @binding(3) var<storage, read_write> poses: array<Pose>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= params.bodyCount) { return; }
  let b = bodies[i];
  let m = bodyMotion(b, velocities[i], params.gravity, params.dt);
  poses[i].p = vec4f(poses[i].p.xyz, length(m.shift) + m.skin + m.turn * b.inertia.w);
  let moves = (b.flags & (BF_DYNAMIC | BF_KINEMATIC)) != 0u && saneVelocity(velocities[i]);
  bodies[i].yp = vec4f(select(vec3f(0.0), params.dt * velocities[i].lin.xyz, moves), b.yp.w);
  bodies[i].yr = vec4f(select(vec3f(0.0), params.dt * velocities[i].ang.xyz, moves && (b.flags & BF_PARTICLE) == 0u), 0.0);
}
