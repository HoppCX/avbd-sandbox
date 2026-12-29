#import "types"
#import "math"
// Algorithm 1, line 37: v = (x - x^t) / h, then damping.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> poses: array<Pose>;
@group(0) @binding(2) var<storage, read> bodies: array<Body>;
@group(0) @binding(3) var<storage, read_write> velocities: array<Velocity>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  // Kinematic bodies keep the velocity they were given.
  if (i >= params.bodyCount || (bodies[i].flags & (BF_DYNAMIC | BF_DEAD)) != BF_DYNAMIC) { return; }
  let lin = (poses[i].p.xyz - bodies[i].x0p.xyz) * params.invDt / (1.0 + params.linearDamping * params.dt);
  let ang = turnSince(bodies[i].x0q, poses[i].q) * params.invDt / (1.0 + params.angularDamping * params.dt);
  velocities[i] = Velocity(vec4f(lin, 0.0), vec4f(ang, 0.0), velocities[i].lin);
}
