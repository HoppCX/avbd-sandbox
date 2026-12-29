#import "convex"
#import "convex-pair"
// Hull against hull and hull against box: the faces of both, every pair of edges that can touch, then a clipped face manifold or one point.

/// Two edges make a face of the difference of the shapes where the arcs between the normals beside them cross.
fn edgesAgainstEdges(a: Shape, b: Shape, tolerance: f32, oldPair: u32) {
  for (var i = 0u; i < a.E; i++) {
    let ea = edgeOf(a, i);
    let from_ = cornerOf(a, ea.x);
    let da = cornerOf(a, ea.y) - from_;
    let left = faceOf(a, ea.z).xyz;
    let right = faceOf(a, ea.w).xyz;
    for (var j = 0u; j < b.E; j++) {
      let eb = edgeOf(b, j);
      let c = dot(faceOf(b, eb.z).xyz, da);
      if (c * dot(faceOf(b, eb.w).xyz, da) >= 0.0) { continue; }
      let onB = cornerOf(b, eb.x);
      let db = cornerOf(b, eb.y) - onB;
      let w = dot(right, db);
      if (dot(left, db) * w >= 0.0 || c * w >= 0.0) { continue; }
      let m = cross(da, db);
      let l2 = dot(m, m);
      if (l2 < 2.5e-5 * dot(da, da) * dot(db, db)) { continue; }
      let n = m * (select(1.0, -1.0, dot(m, left + right) < 0.0) * inverseSqrt(l2));
      if (offer(dot(n, onB - from_), select(tolerance, 0.0, ((i << 7u) | j) == oldPair), n, EDGES)) {
        best.i = i32(i);
        best.j = i32(j);
      }
      if (apart) { return; }
    }
  }
}

/// Contacts of face f of `ref_` with the most opposed face of `inc`. Depths are measured along the normal n of the first shape.
fn faceFace(ref_: Shape, f: u32, inc: Shape, refIsB: bool, n: vec3f) {
  let m = select(n, -n, refIsB);          // out of the reference face
  let g = opposed(inc, m);
  let fan = loopOf(inc, g);
  let size = fan.y + 2u;
  let slack = 2e-4 * min(ref_.size, inc.size);
  let own = faceOf(ref_, f);
  let plane = faceOf(inc, g);
  let base = (select(0u, 1u, refIsB) << 25u) | (f << 19u) | (g << 13u);
  wallsOf(ref_, f, 1.0, m);
  var p = cornerOf(inc, loopCorner(inc, fan, 0u));
  for (var k = 0u; k < size; k++) {
    let to = cornerOf(inc, loopCorner(inc, fan, select(k + 1u, 0u, k + 1u == size)));
    let d = to - p;
    let cut = clipByWalls(p, d, slack);
    if (cut.x <= cut.y) {
      let first = p + cut.x * d;
      putHeight(first, dot(m, first) - own.w, base | select(2048u | (k << 6u) | (cut.enter << 1u), k, cut.x == 0.0), refIsB, m);
      if (cut.y < 1.0 && cut.y > cut.x) {
        let last = p + cut.y * d;
        putHeight(last, dot(m, last) - own.w, base | 2049u | (k << 6u) | (cut.leave << 1u), refIsB, m);
      }
    }
    p = to;
  }
  // Corners of the reference face over the other one.
  if (dot(plane.xyz, m) > -0.05) { return; }
  wallsOf(inc, g, -1.0, m);
  let rim = loopOf(ref_, f);
  for (var k = 0u; k < rim.y + 2u; k++) {
    let q = cornerOf(ref_, loopCorner(ref_, rim, k));
    if (!within(q, -slack)) { continue; }
    let height = over(plane, m, q);
    putHeight(q + height * m, height, base | 64u | k, refIsB, m);
  }
}
/// p lies on the incident face; what is kept is the point on the first shape.
fn putHeight(p: vec3f, height: f32, name: u32, refIsB: bool, m: vec3f) { put(select(p - height * m, p, refIsB), -height, name); }

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let ab = otherPair(id.x);
  if (ab.x == NONE) { return; }
  let shapeA = colliders[ab.x].shape;
  let shapeB = colliders[ab.y].shape;
  if (!((shapeA == SHAPE_HULL && (shapeB == SHAPE_HULL || shapeB == SHAPE_BOX)) || (shapeA == SHAPE_BOX && shapeB == SHAPE_HULL))) { return; }
  // The faces or edges that made last step's contacts are preferred to others that are as good.
  let old = findPrevious(ab.x, ab.y);
  var oldName = NONE;
  if (old != NONE) { oldName = previous[old].c[0].feature & FEATURE_MASK; }
  let oldEdges = old != NONE && (oldName >> 26u) == 1u;
  let oldFace = select(NONE, oldName >> 19u, old != NONE && (oldName >> 26u) == 0u);

  var pair = pairOf(ab.x, ab.y);
  var a: Shape;
  var b: Shape;
  for (var look = 0u; look <= MEETING_PASSES; look++) {
    let at = placePair(pair);
    if (!at.near) { return; }
    a = placePolyhedron(ab.x, at.qA, at.centreA, 0u);
    b = placePolyhedron(ab.y, at.qB, at.centreB, 1u);
    begin(pair.margin);
    let tolerance = toleranceFor(a, b);
    for (var f = 0u; f < a.F; f++) {
      let plane = faceOf(a, f);
      if (offer(-reachOf(b, -plane.xyz) - plane.w, select(0.0, -tolerance, f == oldFace), plane.xyz, FACE)) {
        best.owner = 0u;
        best.i = i32(f);
      }
      if (apart) { return; }
    }
    facesOfSecond(a, b, 0.5 * tolerance, select(NONE, oldFace - 64u, oldFace != NONE && oldFace >= 64u), tolerance);
    if (apart) { return; }
    edgesAgainstEdges(a, b, tolerance, select(NONE, oldName & 0x3fffu, oldEdges));
    if (apart) { return; }
    if (look == MEETING_PASSES || !moveOn(&pair, best.separation, best.n)) { break; }
  }

  let n = best.n;
  if (best.way == FACE) {
    if (best.owner == 0u) { faceFace(a, u32(best.i), b, false, n); } else { faceFace(b, u32(best.i), a, true, n); }
    if (candidates == 0u && best.separation < 0.0) {
      // The deepest corner of the other shape.
      let ownsA = best.owner == 0u;
      var p = vec3f(0.0);
      var most = -1e30;
      for (var i = 0u; i < select(a.V, b.V, ownsA); i++) {
        let q = select(cornerOf(a, i), cornerOf(b, i), ownsA);
        let d = select(dot(n, q), -dot(n, q), ownsA);
        if (d > most) { most = d; p = q; }
      }
      put(select(p, p - best.separation * n, ownsA), -best.separation, 256u);
    }
  } else {
    let ea = edgeOf(a, u32(best.i));
    let eb = edgeOf(b, u32(best.j));
    let ha = 0.5 * (cornerOf(a, ea.y) - cornerOf(a, ea.x));
    let hb = 0.5 * (cornerOf(b, eb.y) - cornerOf(b, eb.x));
    let ma = cornerOf(a, ea.x) + ha;
    let mb = cornerOf(b, eb.x) + hb;
    put(ma + closest(ma - mb, ha, hb).x * ha, -best.separation, (1u << 26u) | (u32(best.i) << 7u) | u32(best.j));
  }
  emitChosen(pair, n, false, old);
}
