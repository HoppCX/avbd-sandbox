// World boxes of the drawn geometry, for the trees that rays walk.
//
// A box covers the shape where it is now and where it was in the previous frame. Its lo.w is the source of the record, its hi.w
// how far the box moved, in metres. The tree keeps the maximum of hi.w above each node, so any ray can tell whether it came
// near something that moves, and light that did not change is never recomputed or blurred over time.
//
// The importer provides hullExtent(d), the box around a hull.
#import "bvh_stats"
#import "bvh_tree"

@group(0) @binding(2) var<storage, read> last: array<Drawn>;
@group(0) @binding(3) var<storage, read_write> drawn: array<Drawn>;
@group(0) @binding(4) var<storage, read_write> boxes: array<Aabb>;

/// Motion of something that appeared or vanished.
const TELEPORTED: f32 = 100.0;

struct Extent { lo: vec3f, hi: vec3f }

fn extentOf(d: Drawn) -> Extent {
  let kind = kindOf(d);
  if (kind == KIND_NONE) { return Extent(vec3f(FAR), vec3f(-FAR)); }
  if (isTriangle(kind)) { return Extent(min(d.a, min(d.b, d.c)), max(d.a, max(d.b, d.c))); }
  if (kind == MESH_HULL) { return hullExtent(d); }
  let r = qmat(rotationOf(d));
  // Radius of a disc with this axis, seen along each world axis.
  let disc = sqrt(max(vec3f(1.0) - r[1] * r[1], vec3f(0.0)));
  var e: vec3f;
  switch (kind) {
    case MESH_BOX: { e = abs(r[0]) * d.c.x + abs(r[1]) * d.c.y + abs(r[2]) * d.c.z; }
    case MESH_SPHERE: { e = vec3f(d.c.x); }
    case MESH_CAPSULE: { e = abs(r[1]) * d.c.y + d.c.x; }
    case MESH_CYLINDER: { e = abs(r[1]) * d.c.y + disc * d.c.x; }
    case MESH_TORUS: { e = disc * d.c.x + d.c.y; }
    default: { e = abs(r[1]) * d.c.y + disc * (d.c.z + d.c.x) + d.c.x; }
  }
  return Extent(d.a - e, d.a + e);
}

fn place(source: u32, d: Drawn) {
  var was = last[source];
  if ((trace.flags & TF_RESET) != 0u) { was = d; }
  let now = extentOf(d);
  let before = extentOf(was);
  var motion = 0.0;
  if (kindOf(d) != kindOf(was)) {
    motion = TELEPORTED;
  } else if (kindOf(d) != KIND_NONE) {
    let shift = max(abs(now.lo - before.lo), abs(now.hi - before.hi));
    motion = max(shift.x, max(shift.y, shift.z));
  }
  drawn[source] = d;
  let gone = kindOf(d) == KIND_NONE && kindOf(was) == KIND_NONE;
  boxes[source] = Aabb(vec4f(min(now.lo, before.lo), select(f32(source), TAG_EMPTY, gone)), vec4f(max(now.hi, before.hi), select(motion, -TAG_EMPTY, gone)));
}
