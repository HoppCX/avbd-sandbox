#import "types"
// Per-body display values: speed (m/s), load (constraint force / weight), solver colour, constraint error (m).
// The error is C*(x^t), what the previous step left behind. It is at hand, exact, and only one step old.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> info: array<vec4f>;
@group(0) @binding(2) var<storage, read> bodies: array<Body>;
@group(0) @binding(3) var<storage, read> velocities: array<Velocity>;
@group(0) @binding(4) var<storage, read> adjacency: array<u32>;
@group(0) @binding(5) var<storage, read> colors: array<u32>;
@group(0) @binding(6) var<storage, read> manifolds: array<Manifold>;
@group(0) @binding(7) var<storage, read> joints: array<Joint>;
@group(0) @binding(8) var<storage, read> springs: array<Spring>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.bodyCount) { return; }
  let speed = length(velocities[i].lin.xyz);
  if ((bodies[i].flags & (BF_DYNAMIC | BF_DEAD)) != BF_DYNAMIC) {
    info[i] = vec4f(speed, 0.0, -1.0, 0.0);
    return;
  }
  var force = 0.0;
  var error = 0.0;
  let contactEnd = adjacency[params.adjContactOffsets + i + 1u];
  for (var e = adjacency[params.adjContactOffsets + i]; e < contactEnd; e++) {
    let m = adjacency[params.adjContactEntries + 2u * e];
    for (var c = 0u; c < min(manifolds[m].count, 4u); c++) {
      force += length(vec3f(manifolds[m].c[c].lambdaN, manifolds[m].c[c].lambdaT, manifolds[m].c[c].lambdaB));
      error = max(error, manifolds[m].c[c].c0.x);
    }
  }
  let linkEnd = adjacency[params.adjStaticOffsets + i + 1u];
  for (var e = adjacency[params.adjStaticOffsets + i]; e < linkEnd; e++) {
    let entry = adjacency[params.adjStaticEntries + e];
    let index = entry & ADJ_INDEX_MASK;
    let tag = entry >> ADJ_TAG_SHIFT;
    if (tag == ADJ_JOINT && (joints[index].flags & JF_BROKEN) == 0u) {
      force += length(joints[index].lamLin.xyz);
      if ((joints[index].flags & JF_LIN_HARD) != 0u) { error = max(error, length(joints[index].c0Lin.xyz)); }
    } else if (tag == ADJ_SPRING && (springs[index].flags & SF_BROKEN) == 0u) {
      force += abs(springs[index].lambda);
      let mode = springs[index].flags & 255u;
      if (mode == SF_ROPE) { error = max(error, springs[index].c0); }
      if (mode == SF_ROD) { error = max(error, abs(springs[index].c0)); }
    }
  }
  let gravity = length(params.gravity);
  let weight = bodies[i].x0p.w * select(9.81, gravity, gravity > 0.0);
  info[i] = vec4f(speed, force / weight, f32(colors[arrayLength(&colors) / 2u + i]), error);
}
