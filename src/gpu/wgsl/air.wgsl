#import "types"
// Drag and lift on surfaces that feel the air, as a change of velocity before a substep. Two dispatches: `press` finds what every triangle
// takes from the air, `gather` adds it up for every vertex, always in the same order. The same as src/cpu/air.ts.

struct AirTriangle {
  bodies: vec3u, held: f32,     // held: the most mass that it may take along, see src/sim/air.ts
  tears: vec3u, _p: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> triangles: array<AirTriangle>;
@group(0) @binding(2) var<storage, read> poses: array<Pose>;
@group(0) @binding(3) var<storage, read> bodies: array<Body>;
@group(0) @binding(4) var<storage, read> springs: array<Spring>;
@group(0) @binding(5) var<storage, read> motion: array<Velocity>;
@group(0) @binding(6) var<storage, read_write> pushes: array<vec4f>;

$WIND

fn torn(spring: u32) -> bool { return spring != NONE && (springs[spring].flags & SF_BROKEN) != 0u; }

@compute @workgroup_size(64)
fn press(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.airTriangleCount) { return; }
  pushes[gid.x] = vec4f(0.0);
  let t = triangles[gid.x];
  if (((bodies[t.bodies.x].flags | bodies[t.bodies.y].flags | bodies[t.bodies.z].flags) & BF_DEAD) != 0u) { return; }
  if (torn(t.tears.x) || torn(t.tears.y) || torn(t.tears.z)) { return; }
  let a = poses[t.bodies.x].p.xyz;
  let b = poses[t.bodies.y].p.xyz - a;
  let c = poses[t.bodies.z].p.xyz - a;
  let n = cross(b, c);
  let twice = length(n);        // the area
  if (twice < 1e-12) { return; }
  let u = windAt(a + (b + c) / 3.0) - (motion[t.bodies.x].lin.xyz + motion[t.bodies.y].lin.xyz + motion[t.bodies.z].lin.xyz) / 3.0;
  let flow = 0.25 * params.airDensity * twice * length(u) * params.dt;
  let across = min(t.held, $FRICTION * flow);
  let along = min(t.held, $PRESSURE * flow);
  pushes[gid.x] = vec4f(across * u + ((along - across) * dot(u, n) / twice) * (n / twice), 0.0);
}
