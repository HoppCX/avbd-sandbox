#import "types"
#import "bvh_tree"
#import "mesh"
#import "math"
// What every triangle of a solid surface could touch in this substep. The triangles are not in the tree: each walks down the tree of the colliders,
// which holds the vertices of all cloths as well.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> bvh: array<Aabb>;
@group(0) @binding(2) var<storage, read> leaves: array<u32>;
@group(0) @binding(3) var<storage, read> colliders: array<Collider>;
@group(0) @binding(4) var<storage, read> poses: array<Pose>;
@group(0) @binding(5) var<storage, read> bodies: array<Body>;
@group(0) @binding(6) var<storage, read> springs: array<Spring>;
@group(0) @binding(7) var<storage, read_write> mesh: array<u32>;
@group(0) @binding(8) var<storage, read_write> counters: array<atomic<u32>, 16>;

/// Where the vertex of a solid surface lies on the flat sheet, metres. It is a sphere, so the words for hulls are free (src/gpu/layout.ts).
fn restOf(collider: u32) -> vec2f { return vec2f(bitcast<f32>(colliders[collider].hull), bitcast<f32>(colliders[collider].sizes)); }
fn isBroken(spring: u32) -> bool { return spring != NONE && (springs[spring].flags & SF_BROKEN) != 0u; }
/// Where a body goes in this step if nothing stops it, of which the pass for the margins has made a note.
fn step_(body: u32) -> vec3f { return bodies[body].yp.xyz; }

@compute @workgroup_size(1)
fn begin() {
  atomicStore(&counters[CNT_PAIRS_MESH], 0u);
  atomicStore(&counters[CNT_MESH_DROPPED], 0u);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let t = id.x;
  if (t >= params.triangleCount) { return; }
  let at_ = t * TRIANGLE_WORDS;
  let v = vec3u(mesh[at_], mesh[at_ + 1u], mesh[at_ + 2u]);
  var flags = mesh[at_ + 3u] & ~MESH_TORN;
  let state = bodies[v.x].flags | bodies[v.y].flags | bodies[v.z].flags;
  let gone = (state & BF_DEAD) != 0u || isBroken(mesh[at_ + 8u]) || isBroken(mesh[at_ + 9u]) || isBroken(mesh[at_ + 10u]);
  if (gone) { flags |= MESH_TORN; }
  mesh[at_ + 3u] = flags;
  let a = poses[v.x].p;
  let b = poses[v.y].p;
  let c = poses[v.z].p;
  if (gone || !sane(a.xyz) || !sane(b.xyz) || !sane(c.xyz)) { return; }

  let family = mesh[at_ + 7u];
  let radius = bitcast<f32>(mesh[at_ + 18u]);
  let margin = max(a.w, max(b.w, c.w));
  let up = cross(b.xyz - a.xyz, c.xyz - a.xyz);
  let n = up / max(length(up), 1e-20);
  let touchesSelf = (flags & MESH_SELF) != 0u;
  let restA = vec2f(bitcast<f32>(mesh[at_ + 12u]), bitcast<f32>(mesh[at_ + 13u]));
  let restB = vec2f(bitcast<f32>(mesh[at_ + 14u]), bitcast<f32>(mesh[at_ + 15u]));
  let restC = vec2f(bitcast<f32>(mesh[at_ + 16u]), bitcast<f32>(mesh[at_ + 17u]));
  let cell = min(distance(restA, restB), min(distance(restB, restC), distance(restC, restA)));
  let grow = radius + margin + select(0.0, ownGap(0.0, cell), touchesSelf);
  let lo = min(a.xyz, min(b.xyz, c.xyz)) - grow;
  let hi = max(a.xyz, max(b.xyz, c.xyz)) + grow;
  // A cloth that does not touch itself is skipped by whole branches of the tree.
  let tag = select(colliderTag(family, true), TAG_NONE, touchesSelf);
  let moving = (state & BF_DYNAMIC) != 0u;

  let leafCount = params.bvhLeafCount;
  let count = params.colliderCount;
  let top = treeTop(leafCount);
  var at = TreeCursor(top, 0u);
  while ((at.index << (2u * at.level)) < count) {
    let node = bvh[levelStart(leafCount, at.level) + at.index];
    let touches = all(lo <= node.hi.xyz) && all(node.lo.xyz <= hi);
    let pointless = tag != TAG_NONE && node.lo.w == tag && node.hi.w == tag;
    if (touches && !pointless) {
      if (at.level > 0u) {
        at = TreeCursor(at.level - 1u, at.index * 4u);
        continue;
      }
      let j = leaves[at.index];
      let body = colliders[j].body;
      let mask = colliders[j].groupMask;
      var wanted = all(v != vec3u(body)) && ((mask >> 16u) & 1u) != 0u && (mask & 0xffffu) != 0u && (moving || (bodies[body].flags & BF_DYNAMIC) != 0u);
      if (wanted && family != 0u && colliders[j].family == family) {
        wanted = touchesSelf && (bodies[body].flags & BF_PARTICLE) != 0u;
        if (wanted) {
          let rest = restOf(j);
          let thickness = radius + colliders[j].lp.w;
          let away = min(distance(rest, restA), min(distance(rest, restB), distance(rest, restC)));
          let own = step_(body);
          let towards = max(distance(own, step_(v.x)), max(distance(own, step_(v.y)), distance(own, step_(v.z))));
          let gap = ownGap(thickness, cell);
          let reach = selfMargin(margin + poses[body].p.w, gap, towards) + gap;
          wanted = away >= NEIGHBOURHOOD * max(cell, thickness) && abs(dot(poses[body].p.xyz - a.xyz, n)) <= reach;
        }
      }
      if (wanted) {
        let slot = atomicAdd(&counters[CNT_PAIRS_MESH], 1u);
        if (slot < params.meshPairCapacity) {
          mesh[params.meshPairs + 2u * slot] = j;
          mesh[params.meshPairs + 2u * slot + 1u] = t;
        }
      }
    }
    at = treeSkip(at.level, at.index, top);
  }
}
