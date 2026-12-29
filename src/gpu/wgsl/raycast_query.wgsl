// One picking ray against the tree and the planes.
#import "raycast"

/// except: a body to look through. frame: the body in whose frame the ray is given, or NONE.
struct Query { o: vec3f, tMax: f32, d: vec3f, except: u32, frame: u32 }
struct Answer {
  point: vec3f,
  t: f32,
  normal: vec3f,
  body: u32,
  local: vec3f,            // hit point in the body frame
  collider: u32,           // NONE = miss; PLANE_BIT | index for planes
  flags: u32,              // BF_* of the body
  rotation: vec4f,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<uniform> query: Query;
@group(0) @binding(2) var<storage, read> bvh: array<Aabb>;
@group(0) @binding(3) var<storage, read> leaves: array<u32>;
@group(0) @binding(4) var<storage, read> colliders: array<Collider>;
@group(0) @binding(5) var<storage, read> planes: array<Collider>;
@group(0) @binding(6) var<storage, read> poses: array<Pose>;
@group(0) @binding(7) var<storage, read> bodies: array<Body>;
@group(0) @binding(8) var<storage, read_write> answer: Answer;

fn rayNode(i: u32) -> Aabb { return bvh[i]; }
fn rayLeaf(i: u32) -> u32 { return leaves[i]; }
fn rayCollider(i: u32) -> Collider {
  var c = colliders[i];
  if (c.body == query.except) { c.shape = NONE; }
  return c;
}
fn rayPose(body: u32) -> Pose { return poses[body]; }

@compute @workgroup_size(1)
fn main() {
  var o = query.o;
  var d = query.d;
  if (query.frame != NONE) {
    o = poses[query.frame].p.xyz + qrot(poses[query.frame].q, o);
    d = qrot(poses[query.frame].q, d);
  }
  var hit = traceClosest(Ray(o, 0.0, d, query.tMax), params.bvhLeafCount);
  var body = NONE;
  if (hit.collider != NONE) { body = colliders[hit.collider].body; }
  for (var i = 0u; i < params.planeCount; i++) {
    let r = rayShape(o, d, planes[i], poses[planes[i].body]);
    if (r.w >= 0.0 && r.w <= hit.t) {
      hit = RayHit(r.xyz, r.w, PLANE_BIT | i);
      body = planes[i].body;
    }
  }
  answer.collider = hit.collider;
  if (hit.collider == NONE) { return; }
  let point = o + hit.t * d;
  answer.point = point;
  answer.t = hit.t;
  answer.normal = hit.n;
  answer.body = body;
  answer.local = qrotInv(poses[body].q, point - poses[body].p.xyz);
  answer.flags = bodies[body].flags;
  answer.rotation = poses[body].q;
}
