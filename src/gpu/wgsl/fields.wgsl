#import "types"
// Blasts, winds and the like: velocity changes applied to all dynamic bodies between two steps. They do not depend on mass, as if
// the field were a sudden acceleration of the air and everything in it.

const FIELD_BLAST: u32 = 0u;
const FIELD_ATTRACT: u32 = 1u;
const FIELD_VORTEX: u32 = 2u;
const FIELD_WIND: u32 = 3u;

struct Field {
  center: vec3f,
  radius: f32,
  direction: vec3f,        // unit: axis of a vortex, heading of a wind
  strength: f32,           // m/s
  kind: u32,
  _p0: u32, _p1: u32, _p2: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> fields: array<Field>;
@group(0) @binding(2) var<storage, read> poses: array<Pose>;
@group(0) @binding(3) var<storage, read> bodies: array<Body>;
@group(0) @binding(4) var<storage, read_write> velocities: array<Velocity>;

fn push(f: Field, position: vec3f) -> vec3f {
  let d = position - f.center;
  let distance = length(d);
  if (distance >= f.radius) { return vec3f(0.0); }
  let away = select(vec3f(0.0, 1.0, 0.0), d / max(distance, 1e-9), distance > 1e-6);
  let share = distance / f.radius;
  let falloff = 1.0 - share * share;
  switch f.kind {
    case FIELD_BLAST: { return f.strength * falloff * away; }
    // Fades out near the centre as well, so that bodies gather there instead of being shot through it.
    case FIELD_ATTRACT: { return -f.strength * falloff * min(1.0, share * 5.0) * away; }
    case FIELD_VORTEX: {
      let outward = d - dot(d, f.direction) * f.direction;
      let arm = length(outward);
      if (arm < 1e-6) { return vec3f(0.0); }
      let radial = outward / arm;
      return f.strength * falloff * min(1.0, 5.0 * arm / f.radius) * (0.8 * cross(f.direction, radial) - 0.4 * radial + 0.3 * f.direction);
    }
    // Even over most of the sphere: a steady wind should not have a visible centre.
    case FIELD_WIND: { return f.strength * (1.0 - smoothstep(0.6, 1.0, share)) * f.direction; }
    default: { return vec3f(0.0); }
  }
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.bodyCount || (bodies[i].flags & (BF_DYNAMIC | BF_DEAD)) != BF_DYNAMIC) { return; }
  var change = vec3f(0.0);
  for (var f = 0u; f < arrayLength(&fields); f++) { change += push(fields[f], poses[i].p.xyz); }
  velocities[i].lin += vec4f(change, 0.0);
}
