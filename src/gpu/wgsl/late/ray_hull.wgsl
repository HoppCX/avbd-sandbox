// rayHull() for whoever has the records of hulls behind `colliders: array<Collider>`. See raycast.wgsl.
#import "raycast"
#import "hull"

/// What is left of the ray between the planes of all faces. Distances count from the point of closest approach, as in raySphere.
fn rayHull(c: Collider, o: vec3f, d: vec3f) -> vec4f {
  let h = hullAt(c.hull, c.sizes);
  let mid = -dot(o, d);
  let foot = o + mid * d;
  var enter = -1e30;
  var leave = 1e30;
  var n = vec3f(0.0);
  for (var f = 0u; f < h.F; f++) {
    let plane = hullPlane(h, f);
    let gap = plane.w - dot(plane.xyz, foot);      // to the face from inside
    let speed = dot(plane.xyz, d);
    if (abs(speed) < 1e-9) {
      if (gap < 0.0) { return RAY_MISS; }
      continue;
    }
    let t = gap / speed;
    if (speed > 0.0) { leave = min(leave, t); } else if (t > enter) { enter = t; n = plane.xyz; }
    if (enter > leave) { return RAY_MISS; }
  }
  return select(vec4f(n, mid + enter), RAY_MISS, mid + enter < 0.0);
}
