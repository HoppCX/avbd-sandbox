// World boxes of all colliders, swept along the body's motion, plus one Stats record per workgroup.
//
// The box covers the shape at both ends of the substep and grows by the resting skin and the rotational motion. Two shapes that can
// meet during the substep therefore always have overlapping boxes, while a pile that falls as a whole does not produce pairs
// sideways, which growing by the isotropic margin would.
//
// lo.w = hi.w = tag of the collider. The tree keeps min and max of the tags below each node; see bvh_tree.wgsl.
#import "math"
#import "bvh_motion"
#import "bvh_stats"
#import "bvh_tree"

struct Sweep {
  back: f32,               // seconds to sweep backwards; only read when `refit` is set
  refit: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<uniform> sweep: Sweep;
@group(0) @binding(2) var<storage, read> colliders: array<Collider>;
@group(0) @binding(3) var<storage, read> bodies: array<Body>;
@group(0) @binding(4) var<storage, read> velocities: array<Velocity>;
@group(0) @binding(5) var<storage, read> poses: array<Pose>;
@group(0) @binding(6) var<storage, read_write> aabbs: array<Aabb>;
@group(0) @binding(7) var<storage, read_write> records: array<Stats>;

var<workgroup> part: array<Stats, 64>;

fn colliderBox(c: Collider) -> Aabb {
  let none = Aabb(vec4f(vec3f(FAR), TAG_EMPTY), vec4f(vec3f(-FAR), -TAG_EMPTY));
  if (c.shape == SHAPE_PLANE || c.shape > SHAPE_HULL) { return none; }
  let b = bodies[c.body];
  let x = poses[c.body];
  let v = velocities[c.body];
  // A body that blew up must not poison the bounds of everybody else.
  if ((b.flags & BF_DEAD) != 0u || !sane(x.p.xyz) || !sane(x.q.xyz) || !saneVelocity(v)) { return none; }

  let center = x.p.xyz + qrot(x.q, c.lp.xyz);
  var ext = vec3f(c.lp.w);
  if (c.shape == SHAPE_BOX || c.shape == SHAPE_HULL) {
    let r = qmat(qmul(x.q, c.lq));
    ext = abs(r[0]) * c.half.x + abs(r[1]) * c.half.y + abs(r[2]) * c.half.z;
  } else if (c.shape == SHAPE_CYLINDER) {
    let axis = qrot(qmul(x.q, c.lq), vec3f(0.0, 1.0, 0.0));
    ext = ext * sqrt(max(vec3f(1.0) - axis * axis, vec3f(0.0))) + abs(axis) * c.half.y;
  } else if (c.shape == SHAPE_CAPSULE) {
    ext += abs(qrot(qmul(x.q, c.lq), vec3f(0.0, c.half.y, 0.0)));
  }

  let m = bodyMotion(b, v, params.gravity, select(params.dt, -sweep.back, sweep.refit != 0u));
  // Spinning a sphere about its own centre changes nothing, so only the offset of that centre counts.
  let reach = select(b.inertia.w, length(c.lp.xyz), c.shape == SHAPE_SPHERE);
  ext += m.skin + m.turn * reach;
  let lo = center - ext + min(m.shift, vec3f(0.0));
  let hi = center + ext + max(m.shift, vec3f(0.0));
  let tag = colliderTag(c.family, (b.flags & BF_DYNAMIC) != 0u);
  return Aabb(vec4f(lo, tag), vec4f(hi, tag));
}

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let i = group.x * 64u + lane;
  part[lane] = emptyStats();
  if (i < params.colliderCount) {
    let box = colliderBox(colliders[i]);
    aabbs[i] = box;
    if (box.lo.x <= box.hi.x) {
      let center = 0.5 * (box.lo.xyz + box.hi.xyz);
      let size = box.hi.xyz - box.lo.xyz;
      part[lane] = Stats(center, 1.0, center, log2(max(max(size.x, max(size.y, size.z)), 1e-6)), center, 0.0, vec3f(0.0), 0.0);
    }
  }
  workgroupBarrier();
  if (lane < 8u) {
    var sum = part[lane * 8u];
    for (var k = 1u; k < 8u; k++) { sum = mergeStats(sum, part[lane * 8u + k]); }
    part[lane * 8u] = sum;
  }
  workgroupBarrier();
  if (lane == 0u) {
    var sum = part[0];
    for (var k = 1u; k < 8u; k++) { sum = mergeStats(sum, part[k * 8u]); }
    records[group.x] = sum;
  }
}
