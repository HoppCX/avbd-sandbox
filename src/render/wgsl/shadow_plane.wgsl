// Planes in the space of a shadow cascade. Depths along the light are in metres here, points of a map in texels.

/// Texels along the side of a block in shadow_coarse.wgsl.
const BLOCK: u32 = 32u;

struct Receiver { uv: vec2f, z: f32, slope: vec2f, texel: f32, extent: f32, range: f32 }

/// Position and depth gradient in one cascade.
fn receiverIn(c: u32, pos: vec3f, n: vec3f) -> Receiver {
  let info = frame.cascades[c];
  let m = frame.views[VIEW_CASCADE0 + c];
  let toward = select(-n, n, dot(n, frame.sun.xyz) >= 0.0);
  let nl = max(dot(toward, frame.sun.xyz), 0.0);
  // The offset is always towards the light, even on faces turned away from it: solid bodies still shade those, while thin
  // cloth receives the light that falls on its far side.
  // Where the light only grazes, a triangle mesh shades itself in facets that its smooth normals do not have. A larger offset
  // along the normal lifts the receiver over those; it cannot detach a shadow visibly, because such faces are nearly dark.
  let grazing = 1.0 - smoothstep(0.05, 0.45, nl);
  let p = pos + (toward * mix(0.3, 2.5, grazing) + frame.sun.xyz * 0.3) * info.x;
  let q = m * vec4f(p, 1.0);
  let axisX = vec3f(m[0].x, m[1].x, m[2].x) * info.y;
  let axisY = vec3f(m[0].y, m[1].y, m[2].y) * info.y;
  // On the plane n.(dx X + dy Y + dz Z) = 0 with Z = -sun, so dz follows from dx and dy.
  let slope = clamp(vec2f(dot(toward, axisX), dot(toward, axisY)) / max(nl, 0.08), vec2f(-6.0), vec2f(6.0));
  return Receiver(vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5), q.z, slope, info.x, info.y, info.z);
}

/// Depth gradient of level ground.
fn levelSlope(c: u32) -> vec2f {
  let m = frame.views[VIEW_CASCADE0 + c];
  return vec2f(m[1].x, m[1].y) * frame.cascades[c].y / frame.sun.y;
}

/// Depth of a level plane at a point of the map, compared with the middle. Taking it away makes all level planes flat, whatever the sun's height.
fn levelled(c: u32, texel: vec2f) -> f32 {
  return dot(levelSlope(c), (texel / frame.shadowRes - 0.5) * vec2f(2.0, -2.0) * frame.cascades[c].y);
}
