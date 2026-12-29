#import "types"
// What the triangles around a vertex have taken from the air (air.wgsl), a third of it each.

@group(0) @binding(0) var<uniform> params: Params;
/// The number of vertices, then body and first entry of each, and one end more; then the triangles of all vertices, one after the other.
@group(0) @binding(1) var<storage, read> members: array<u32>;
@group(0) @binding(2) var<storage, read> pushes: array<vec4f>;
@group(0) @binding(3) var<storage, read> bodies: array<Body>;
@group(0) @binding(4) var<storage, read_write> velocities: array<Velocity>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= members[0]) { return; }
  let at = 1u + 2u * gid.x;
  let i = members[at];
  if ((bodies[i].flags & (BF_DYNAMIC | BF_DEAD)) != BF_DYNAMIC) { return; }
  var sum = vec3f(0.0);
  for (var e = members[at + 1u]; e < members[at + 3u]; e++) { sum += pushes[members[e]].xyz; }
  let change = vec4f(sum / (3.0 * bodies[i].x0p.w), 0.0);
  velocities[i].lin += change;
  // The initial guess reads from the difference of the two how far the solver let the body fall. The air is no part of that.
  velocities[i].prevLin += change;
}
